import { EVENTS_TABLE } from '../core/chronicle.js';
import { getJson, HttpError } from '../core/http.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Your Bandcamp collection (purchases) and wishlist.
 *
 * Bandcamp has no fan API (it stopped issuing developer keys), so this uses
 * the same internal endpoints the website's collection page calls
 * (fan/2/collection_summary, fancollection/1/collection_items and
 * wishlist_items), signed in with the "identity" cookie from a logged-in
 * browser. Those endpoints are unsupported and may change without notice.
 * The cookie is full access to your account: it's stored like a password,
 * in ~/.otso/config with owner-only permissions, and only ever sent to
 * bandcamp.com.
 *
 * Items come newest first, paged with an older_than_token, so later syncs
 * stop at the first page that holds an item already stored.
 */

const ROOT = 'https://bandcamp.com';
const PAGE = 100;

/** Accept the bare value, "identity=…", or a whole Cookie header. */
export function identityCookie(input: string): string {
  const v = input.trim();
  const m = v.match(/(?:^|;\s*)identity=([^;]+)/);
  return m ? m[1] : v.replace(/^identity=/, '');
}

const headers = (cookie: string) => ({ Cookie: `identity=${identityCookie(cookie)}`, 'Content-Type': 'application/json' });

async function summary(cookie: string) {
  try {
    return await getJson<any>(`${ROOT}/api/fan/2/collection_summary`, { headers: headers(cookie), retries: 2 });
  } catch (err) {
    if (err instanceof HttpError && (err.status === 401 || err.status === 403)) throw new Error('Bandcamp did not accept the cookie (signed out, or it expired). Run: otso auth bandcamp');
    throw err;
  }
}

export function bandcampRow(item: any, list: 'collection' | 'wishlist') {
  const kind = item.tralbum_type === 't' || item.item_type === 'track' ? 'track' : item.item_type === 'package' ? 'merch' : 'album';
  const at = iso(list === 'collection' ? item.purchased ?? item.added : item.added ?? item.purchased);
  return {
    source_id: `bandcamp-${list}-${item.tralbum_type ?? kind[0]}${item.tralbum_id ?? item.item_id}`,
    type: list === 'collection' ? 'BuyAction' : 'WantAction',
    source: 'bandcamp',
    additionalType: list === 'collection' ? 'Purchase' : 'Wishlist',
    name: `${item.item_title ?? item.album_title ?? 'Untitled'} by ${item.band_name ?? 'unknown artist'}`,
    description: [kind, item.featured_track_title && `featuring “${item.featured_track_title}”`, item.why].filter(Boolean).join(' · '),
    startTime: at,
    object: {
      name: item.item_title ?? item.album_title,
      byArtist: [{ name: item.band_name }],
      url: item.item_url ?? null,
      kind,
      genre: item.genre_id ?? null,
    },
  };
}

export const bandcamp: Connector = {
  id: 'bandcamp',
  displayName: 'Bandcamp',
  description: 'Your collection and wishlist (unofficial API)',
  kind: 'api',
  dbPath: 'bandcamp/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://bandcamp.com/login',
    instructions: [
      'Bandcamp has no official fan API, so otso uses your browser sign-in cookie. Treat it like your password.',
      'Sign in at bandcamp.com, open the browser developer tools > Application (or Storage) > Cookies > https://bandcamp.com,',
      'and copy the value of the cookie named "identity". Signing out of Bandcamp in that browser ends it.',
    ],
    fields: [{ name: 'identity', label: 'identity cookie', secret: true }],
    async verify(creds) {
      creds.identity = identityCookie(creds.identity);
      const s = await summary(creds.identity);
      if (!s?.fan_id) throw new Error('Bandcamp did not accept the cookie');
      creds.fanId = String(s.fan_id);
      return s.collection_summary?.username || `fan ${s.fan_id}`;
    },
  },

  async sync({ store, credentials, full, log }) {
    const fanId = credentials.fanId || String((await summary(credentials.identity))?.fan_id ?? '');
    if (!fanId) throw new Error('Bandcamp did not accept the cookie. Run: otso auth bandcamp');
    const stored = (id: string) => !!store.db.query('SELECT 1 FROM events WHERE source_id = ?').get(id);
    const stats: RunStats = {};
    const counts: string[] = [];
    for (const [list, endpoint] of [['collection', 'collection_items'], ['wishlist', 'wishlist_items']] as const) {
      let token = `${Math.floor(Date.now() / 1000)}::a::`;
      let n = 0;
      for (;;) {
        const res = await getJson<any>(`${ROOT}/api/fancollection/1/${endpoint}`, {
          method: 'POST',
          headers: headers(credentials.identity),
          body: JSON.stringify({ fan_id: Number(fanId), older_than_token: token, count: PAGE }),
        });
        const rows = (res?.items ?? []).map((i: any) => bandcampRow(i, list));
        const fresh = full ? rows : rows.filter((r: any) => !stored(r.source_id));
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, fresh));
        n += fresh.length;
        if (!res?.more_available || !res?.last_token || fresh.length < rows.length || !rows.length) break;
        token = res.last_token;
      }
      counts.push(`${n.toLocaleString()} ${list === 'collection' ? 'purchases' : 'wishlist items'}`);
    }
    log(`${counts.join(', ')}${full ? '' : ' new'}`);
    return stats;
  },
};
