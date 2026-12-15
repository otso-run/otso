import type { ChronicleStore, TableDef } from '../../core/chronicle.js';
import { getJson } from '../../core/http.js';
import type { RunStats } from '../types.js';
import { addStats } from '../util.js';
import { atUri, describe } from './store.js';

/**
 * Other people's replies, quotes, likes and reposts of your records live in
 * their repos, not yours. Constellation (constellation.microcosm.blue) indexes
 * every link between records across the network, so for each of your records
 * it can say who linked to it and from where. That's optional (it's a third
 * party service) and turned on with `otso config set atproto-backlinks on`.
 *
 * Per record: /links/all lists which collections and paths point at it, then
 * getBacklinks pages through each. Replies and quotes get their text from the
 * Bluesky AppView; everyone gets a handle.
 *
 * A routine sync checks records from the last 30 days and any never checked;
 * --full checks everything again. A link that's gone when a source was read
 * in full (an unlike, a deleted reply) is marked removed_at.
 */

export const CONSTELLATION = process.env.OTSO_CONSTELLATION_URL ?? 'https://constellation.microcosm.blue';
const APPVIEW = process.env.OTSO_ATPROTO_APPVIEW ?? 'https://public.api.bsky.app';
// Constellation asks clients to say who they are; a project name, nothing personal.
const UA = { 'User-Agent': 'otso-cli (https://otso.run; atproto backlinks)' };
const RECENT_DAYS = 30;
const MAX_PAGES = 50;

export const BACKLINKS_TABLE: TableDef = {
  name: 'backlinks',
  key: 'id',
  columns: ['id', 'subject', 'source', 'kind', 'did', 'handle', 'uri', 'title', 'text', 'json', 'created_at', 'seen_at', 'removed_at'],
};

/** What a link means, from the collection and path it came from. */
export function linkKind(collection: string, path: string): string {
  if (collection === 'app.bsky.feed.like') return 'like';
  if (collection === 'app.bsky.feed.repost') return 'repost';
  if (collection === 'app.bsky.feed.post') {
    if (path === '.reply.parent.uri') return 'reply';
    if (path === '.reply.root.uri') return 'thread';
    if (path.startsWith('.embed.record')) return 'quote';
    return 'mention';
  }
  return collection.split('.').pop() ?? collection;
}

interface Link {
  did: string;
  collection: string;
  rkey: string;
}

async function linksTo(subject: string, collection: string, path: string): Promise<{ links: Link[]; complete: boolean }> {
  const links: Link[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const p = new URLSearchParams({ subject, source: `${collection}:${path.replace(/^\./, '')}`, limit: '100' });
    if (cursor) p.set('cursor', cursor);
    const res = await getJson<any>(`${CONSTELLATION}/xrpc/blue.microcosm.links.getBacklinks?${p}`, { headers: UA });
    links.push(...(res?.records ?? []));
    cursor = res?.cursor ?? undefined;
    if (!cursor) return { links, complete: true };
  }
  return { links, complete: false };
}

async function inBatches<T>(items: string[], size: number, fn: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await fn(items.slice(i, i + size)).catch(() => [] as T[])));
  return out;
}

export async function syncBacklinks(
  store: ChronicleStore,
  opts: { did: string; full: boolean; log: (m: string) => void; now?: Date },
  stats: RunStats
): Promise<number> {
  store.ensureTable(BACKLINKS_TABLE);
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - RECENT_DAYS * 86400_000).toISOString();
  // Records people respond to: ones with something to read (posts, documents),
  // not your own likes, follows and reposts.
  const subjects = store.db
    .query(
      `SELECT uri FROM records
       WHERE deleted_at IS NULL AND COALESCE(text, '') != ''
         AND (?1 OR backlinks_checked_at IS NULL OR created_at >= ?2)
       ORDER BY created_at DESC`
    )
    .all(opts.full ? 1 : 0, since) as { uri: string }[];
  if (!subjects.length) return 0;

  const seenAt = now.toISOString();
  const markChecked = store.db.prepare('UPDATE records SET backlinks_checked_at = ? WHERE uri = ?');
  const existing = store.db.prepare('SELECT id FROM backlinks WHERE subject = ? AND source = ? AND removed_at IS NULL');
  const remove = store.db.prepare('UPDATE backlinks SET removed_at = ? WHERE id = ?');
  let total = 0;

  for (const { uri: subject } of subjects) {
    let all: any;
    try {
      all = await getJson<any>(`${CONSTELLATION}/links/all?target=${encodeURIComponent(subject)}`, { headers: UA });
    } catch (err: any) {
      opts.log(`Backlinks stopped early: ${err?.message ?? err}`);
      break;
    }
    const rows: Record<string, any>[] = [];
    for (const [collection, paths] of Object.entries<Record<string, { records?: number }>>(all?.links ?? {})) {
      for (const [path, counts] of Object.entries(paths)) {
        const source = `${collection}:${path}`;
        const { links, complete } = (counts?.records ?? 0) > 0 ? await linksTo(subject, collection, path) : { links: [], complete: true };
        const ids = new Set<string>();
        for (const l of links) {
          if (l.did === opts.did) continue; // your own postgates, threadgates, self-replies
          const uri = atUri(l.did, l.collection, l.rkey);
          const id = `${uri} ${path} ${subject}`;
          ids.add(id);
          rows.push({ id, subject, source, kind: linkKind(l.collection, path), did: l.did, uri, seen_at: seenAt, removed_at: null });
        }
        if (complete) {
          for (const { id } of existing.all(subject, source) as { id: string }[]) if (!ids.has(id)) remove.run(seenAt, id);
        }
      }
    }
    // Sources that no longer link at all.
    const live = new Set(rows.map((r) => r.source));
    for (const { source } of store.db.query('SELECT DISTINCT source FROM backlinks WHERE subject = ? AND removed_at IS NULL').all(subject) as { source: string }[]) {
      if (!live.has(source) && all?.links) for (const { id } of existing.all(subject, source) as { id: string }[]) remove.run(seenAt, id);
    }

    if (rows.length) {
      // Text for replies, quotes and mentions; a handle for everyone.
      const posts = rows.filter((r) => r.uri.includes('/app.bsky.feed.post/'));
      const fetched = await inBatches([...new Set(posts.map((r) => r.uri as string))], 25, async (uris) => {
        const p = new URLSearchParams();
        for (const u of uris) p.append('uris', u);
        return ((await getJson<any>(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${p}`))?.posts ?? []) as any[];
      });
      const byUri = new Map(fetched.map((p) => [p.uri, p]));
      const profiles = await inBatches([...new Set(rows.map((r) => r.did as string))], 25, async (dids) => {
        const p = new URLSearchParams();
        for (const d of dids) p.append('actors', d);
        return ((await getJson<any>(`${APPVIEW}/xrpc/app.bsky.actor.getProfiles?${p}`))?.profiles ?? []) as any[];
      });
      const handles = new Map(profiles.map((p) => [p.did, p.handle]));
      // When the AppView can't be reached, keep what an earlier sync stored
      // rather than overwriting it with nothing.
      const stored = store.db.prepare('SELECT handle, title, text, json, created_at FROM backlinks WHERE id = ?');
      for (const r of rows) {
        Object.assign(r, (stored.get(r.id) as Record<string, unknown> | null) ?? {});
        const post = byUri.get(r.uri);
        r.handle = post?.author?.handle ?? handles.get(r.did) ?? r.handle ?? null;
        if (post?.record) {
          const { title, text } = describe(post.record);
          r.title = title;
          r.text = text;
          r.json = JSON.stringify(post.record);
          r.created_at = post.record.createdAt ?? post.indexedAt ?? null;
        }
      }
      addStats(stats, 'backlinks', store.upsert(BACKLINKS_TABLE, rows));
      total += rows.length;
    }
    markChecked.run(seenAt, subject);
  }
  return total;
}
