import { createHmac, randomUUID } from 'node:crypto';
import { EVENTS_TABLE, type ChronicleStore, type Row } from '../core/chronicle.js';
import type { Credentials } from '../core/credentials.js';
import { getJson, HttpError, request } from '../core/http.js';
import { RELAY_REDIRECT_URI, waitForAuthorizationCode } from '../core/oauth.js';
import { iso } from '../core/time.js';
import { fetchImages, type WantedImage } from './images.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * MLTSHP: the files you posted to your shakes, and the ones you liked.
 * API reference (needs an account): https://mltshp.com/developers/reference
 *
 * Signing in follows an early OAuth 2 draft: the access token comes with a
 * secret, and every request is signed with it instead of sending a bearer
 * token. No expiry or refresh token is documented.
 *
 * Every list is newest first and pages backwards by `pivot_id`. A sync reads
 * from the top down to a file that was on the first page last time. The
 * stretches still to be read are saved after every page, so any sync that is
 * cut short keeps what it has and the next one carries on.
 *
 * Files are only ever added: one you deleted or no longer like stays here.
 * Their images are downloaded to <source>/images/<sharekey>.<ext>.
 */

const HOST = 'mltshp.com';
const API = `https://${HOST}`;
const ATTEMPTS = 4;

class RequestLimitError extends Error {}

/** Swapped in tests, so retries don't wait. */
export const mltshpRetry = { delayMs: 1000 };

/**
 * The Authorization header for a GET. The port in the signed text is 80 even
 * though requests go over HTTPS: MLTSHP's docs say its API has a bug there.
 */
export function macHeader(token: string, secret: string, path: string, timestamp: number, nonce: string): string {
  const text = [token, timestamp, nonce, 'GET', HOST, 80, path, ''].join('\n');
  const signature = createHmac('sha1', secret).update(text).digest('base64');
  return `MAC token="${token}", timestamp="${timestamp}", nonce="${nonce}", signature="${signature}"`;
}

async function get(creds: Credentials, path: string): Promise<any> {
  const url = `${API}${path}`;
  for (let attempt = 1; ; attempt++) {
    // A nonce is good for one request, so each retry is signed again.
    const nonce = randomUUID().replaceAll('-', '');
    const Authorization = macHeader(creds.accessToken, creds.tokenSecret, path, Math.floor(Date.now() / 1000), nonce);
    const res = await request(url, { headers: { Authorization }, retries: 0, retryRateLimit: false }).catch((err) => {
      if (attempt >= ATTEMPTS) throw err;
      return null;
    });
    if (res?.ok) return res.json();
    if (res && (res.status < 500 || attempt >= ATTEMPTS)) {
      // MLTSHP answers 400, not 429, once the hour's requests are used up.
      if (res.status === 429 || (res.status === 400 && res.headers.get('x-ratelimit-remaining')?.trim() === '0')) throw new RequestLimitError();
      if (res.status === 401) throw new Error('MLTSHP did not accept the saved sign-in (it may have been revoked). Run: otso auth mltshp');
      throw new HttpError(res.status, url, await res.text().catch(() => ''));
    }
    await new Promise((r) => setTimeout(r, mltshpRetry.delayMs * 2 ** (attempt - 1)));
  }
}

export function fileRow(file: any, kind: 'post' | 'like', shake?: any): Row {
  return {
    source_id: `${kind}-${file.sharekey}`,
    type: kind === 'like' ? 'LikeAction' : 'CreateAction',
    source: 'mltshp',
    object: {
      name: file.title || file.name || file.sharekey,
      text: file.description || '',
      filename: file.name || undefined,
      url: file.permalink_page || `${API}/p/${file.sharekey}`,
      author: file.user?.name ?? null,
      shake: shake?.name,
      shake_url: shake?.url,
      image: file.original_image_url || undefined,
      // Videos are links to another site.
      link: file.url || undefined,
      width: file.width,
      height: file.height,
      nsfw: !!file.nsfw,
      views: file.views,
      likes: file.likes,
      saves: file.saves,
      comments: file.comments,
    },
    // For a like too: MLTSHP doesn't say when you liked something.
    end_time: iso(file.posted_at),
  };
}

interface List {
  id: string;
  path: string;
  /** Where the response keeps its files. */
  key: string;
  /** Null for a file that isn't stored (someone else's, in a group shake). */
  row(file: any): Row | null;
}

/** Files still to read: older than `before` (null: from the top), down to any file in `until` (none: to the end). */
interface Gap {
  before: string | null;
  until: string[];
}

interface Progress {
  /**
   * The files on the first page last time. Not just the stored ones: most of
   * a group shake may be other people's.
   */
  top: string[];
  gaps: Gap[];
}

/** Reads one list; returns how many files it went through. */
async function readList(list: List, creds: Credentials, store: ChronicleStore, full: boolean, stats: RunStats): Promise<number> {
  const stateKey = `list:${list.id}`;
  const saved = full ? null : (JSON.parse(store.getState(stateKey) ?? 'null') as Progress | null);
  let top = saved?.top ?? [];
  // What's new since the last sync, then anything an earlier sync didn't get to.
  const gaps: Gap[] = [{ before: null, until: top }, ...(saved?.gaps ?? [])];
  let read = 0;

  while (gaps.length) {
    const { before, until } = gaps[0];
    const res = await get(creds, before === null ? list.path : `${list.path}/before/${encodeURIComponent(before)}`);
    const files: any[] = (res?.[list.key] ?? []).filter((f: any) => f?.sharekey);
    read += files.length;
    addStats(stats, 'events', store.upsert(EVENTS_TABLE, files.map(list.row).filter((r) => r !== null)));

    if (before === null) top = files.map((f) => f.sharekey);
    const last = files.at(-1);
    const next = last ? String(last.pivot_id ?? last.sharekey) : null;
    if (next === null || next === before || files.some((f) => until.includes(f.sharekey))) gaps.shift();
    else gaps[0] = { before: next, until };
    store.setState(stateKey, JSON.stringify({ top, gaps } satisfies Progress));
  }
  return read;
}

/** The image of every stored post and like; one that is both is fetched once. */
function storedImages(store: ChronicleStore): WantedImage[] {
  return store.db
    .query(
      `SELECT substr(source_id, instr(source_id, '-') + 1) AS id, json_extract(object, '$.image') AS url
       FROM events WHERE json_extract(object, '$.image') IS NOT NULL`,
    )
    .all() as WantedImage[];
}

export const mltshp: Connector = {
  id: 'mltshp',
  displayName: 'MLTSHP',
  description: 'Files you posted and liked, with their images',
  kind: 'api',
  dbPath: 'mltshp/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: `${API}/developers/new-api-application`,
    instructions: [
      'Register an application at mltshp.com/developers/new-api-application (any title and description), or open one you have at mltshp.com/developers/apps.',
      `Set its redirect URL to ${RELAY_REDIRECT_URI} (it passes the sign-in back to this Mac).`,
      'Enter its key and secret; your browser then opens so you can allow access.',
      'MLTSHP only offers read and write access together. Otso only reads.',
    ],
    fields: [
      { name: 'clientId', label: 'Key' },
      { name: 'clientSecret', label: 'Secret', secret: true },
    ],
    async verify(creds) {
      if (!creds.accessToken || !creds.tokenSecret) {
        const authorize = new URL(`${API}/api/authorize`);
        authorize.search = new URLSearchParams({
          response_type: 'code',
          client_id: creds.clientId,
          redirect_uri: RELAY_REDIRECT_URI,
        }).toString();
        const code = await waitForAuthorizationCode({ authorizeUrl: authorize.toString(), stateOptional: true, log: console.log });
        const t = await getJson<any>(`${API}/api/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: RELAY_REDIRECT_URI,
            client_id: creds.clientId,
            client_secret: creds.clientSecret,
          }).toString(),
          // The code works once.
          retries: 0,
        });
        if (!t?.access_token || !t.secret) throw new Error('MLTSHP did not return an access token');
        creds.accessToken = t.access_token;
        creds.tokenSecret = t.secret;
      }
      const me = await get(creds, '/api/user');
      if (!me?.name) throw new Error('MLTSHP did not accept the sign-in');
      return me.name;
    },
  },

  async sync({ store, credentials, full, log, sourceDir }) {
    if (!credentials.accessToken || !credentials.tokenSecret) throw new Error('Not signed in to MLTSHP. Run: otso auth mltshp');
    const stats: RunStats = {};
    let read = 0;
    try {
      const me = await get(credentials, '/api/user');
      const shakes: any[] = (await get(credentials, '/api/shakes'))?.shakes ?? [];
      const lists: List[] = [
        ...shakes.map((shake) => ({
          id: `shake-${shake.id}`,
          path: `/api/shakes/${shake.id}`,
          key: 'sharedfiles',
          // A group shake also has what its other members posted.
          row: (f: any) => (f.user?.name === me.name ? fileRow(f, 'post', shake) : null),
        })),
        { id: 'favorites', path: '/api/favorites', key: 'favorites', row: (f: any) => fileRow(f, 'like') },
      ];
      for (const list of lists) read += await readList(list, credentials, store, full, stats);
    } catch (err) {
      if (!(err instanceof RequestLimitError)) throw err;
      if (!read && !stats.events) throw new Error("MLTSHP's request limit is used up. Try again later");
      log("Reached MLTSHP's request limit; the next sync carries on from here");
    }
    log(`${(stats.events?.inserted ?? 0).toLocaleString()} new posts and likes`);
    await fetchImages({ store, sourceDir, full, log }, storedImages(store), stats);
    return stats;
  },
};
