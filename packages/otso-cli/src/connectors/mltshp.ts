import { createHmac, randomUUID } from 'node:crypto';
import { EVENTS_TABLE, type ChronicleStore, type Row } from '../core/chronicle.js';
import type { Credentials } from '../core/credentials.js';
import { getJson, HttpError } from '../core/http.js';
import { RELAY_REDIRECT_URI, waitForAuthorizationCode } from '../core/oauth.js';
import { iso } from '../core/time.js';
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
 * Every list is newest first and pages backwards by `pivot_id`. A list's
 * position is saved after each page, so a first sync that is cut short
 * carries on from there; later syncs read from the top down to a file that was
 * on the first page last time.
 *
 * Files are only ever added: one you deleted or no longer like stays here.
 */

const HOST = 'mltshp.com';
const API = `https://${HOST}`;
const ATTEMPTS = 4;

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
  for (let attempt = 1; ; attempt++) {
    // A nonce is good for one request, so each retry is signed again.
    const nonce = randomUUID().replaceAll('-', '');
    const Authorization = macHeader(creds.accessToken, creds.tokenSecret, path, Math.floor(Date.now() / 1000), nonce);
    try {
      return await getJson<any>(`${API}${path}`, { headers: { Authorization }, retries: 0, retryRateLimit: false });
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        throw new Error('MLTSHP did not accept the saved sign-in (it may have been revoked). Run: otso auth mltshp');
      }
      if ((err instanceof HttpError && err.status < 500) || attempt >= ATTEMPTS) throw err;
      await new Promise((r) => setTimeout(r, mltshpRetry.delayMs * 2 ** (attempt - 1)));
    }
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

/** Reads one list; returns how many files it went through. */
async function readList(list: List, creds: Credentials, store: ChronicleStore, full: boolean, stats: RunStats): Promise<number> {
  const stateKey = `before:${list.id}`;
  // The files on the first page last time. Not just the stored ones: most of a
  // group shake may be other people's.
  const topKey = `top:${list.id}`;
  const topOf = (files: any[]) => JSON.stringify(files.map((f) => f.sharekey));
  const page = async (before: string | null) => {
    const res = await get(creds, before === null ? list.path : `${list.path}/before/${encodeURIComponent(before)}`);
    const files: any[] = (res?.[list.key] ?? []).filter((f: any) => f?.sharekey);
    const last = files.at(-1);
    const next = last ? String(last.pivot_id ?? last.sharekey) : null;
    return { files, next: next === before ? null : next };
  };
  const rowsOf = (files: any[]) => files.map(list.row).filter((r) => r !== null);
  let read = 0;

  // '' once the end was reached, a pivot_id if a sync stopped partway, null if never read.
  let position = full ? null : store.getState(stateKey);

  if (position !== null) {
    // What's new since the last sync. Stored only once it joins up with what
    // is already there, so a failure in between can't leave a gap.
    const seen = new Set<string>(JSON.parse(store.getState(topKey) ?? '[]'));
    let top: string | null = null;
    const fresh: Row[] = [];
    for (let before: string | null = null; ; ) {
      const { files, next } = await page(before);
      read += files.length;
      top ??= topOf(files);
      fresh.push(...rowsOf(files));
      if (next === null || files.some((f) => seen.has(f.sharekey))) break;
      before = next;
    }
    addStats(stats, 'events', store.upsert(EVENTS_TABLE, fresh));
    if (top) store.setState(topKey, top);
  }

  while (position !== '') {
    const { files, next } = await page(position);
    read += files.length;
    addStats(stats, 'events', store.upsert(EVENTS_TABLE, rowsOf(files)));
    if (position === null) store.setState(topKey, topOf(files));
    position = next ?? '';
    store.setState(stateKey, position);
  }
  return read;
}

export const mltshp: Connector = {
  id: 'mltshp',
  displayName: 'MLTSHP',
  description: 'Files you posted and liked',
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

  async sync({ store, credentials, full, log }) {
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
      if (!(err instanceof HttpError) || err.status !== 429) throw err;
      if (!read && !stats.events) throw new Error("MLTSHP's request limit is used up. Try again later");
      log("Reached MLTSHP's request limit; the next sync carries on from here");
    }
    log(`${(stats.events?.inserted ?? 0).toLocaleString()} new posts and likes`);
    return stats;
  },
};
