import { EVENTS_TABLE } from '../core/chronicle.js';
import { getJson } from '../core/http.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, shortHash } from './util.js';

/**
 * Bluesky (or any atproto PDS): your posts and replies, reposts, likes and
 * bookmarks.
 *
 * Posts, reposts and likes are public records in your repository, read with
 * com.atproto.repo.listRecords; the text of posts you reposted or liked comes
 * from the public AppView. Bookmarks are private, so they need a session.
 *
 * Signing in uses an app password (Settings > Privacy and security > App
 * passwords). atproto OAuth limits command-line ("public") clients to
 * two-week sessions, which would break scheduled syncs; an app password keeps
 * working until you revoke it, and can't change your password or email.
 *
 * Every list is read newest first and stops at the first page with nothing
 * new, so after the first sync a run is a few requests.
 */

const APPVIEW = 'https://public.api.bsky.app';
const PAGE = 100;

export interface Identity {
  did: string;
  pds: string;
  handle: string;
}

/** Handle (or DID) → DID → PDS, the atproto way. */
export async function resolveIdentity(handleOrDid: string): Promise<Identity> {
  const input = handleOrDid.trim().replace(/^@/, '');
  const did = input.startsWith('did:')
    ? input
    : (await getJson<any>(`${APPVIEW}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(input)}`)).did;
  if (!did) throw new Error(`Couldn't find the Bluesky account ${input}`);
  const doc = did.startsWith('did:web:')
    ? await getJson<any>(`https://${did.slice(8)}/.well-known/did.json`)
    : await getJson<any>(`https://plc.directory/${did}`);
  const pds = (doc?.service ?? []).find((s: any) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer')?.serviceEndpoint;
  if (!pds || !/^https:\/\//.test(pds)) throw new Error(`No PDS found for ${input}`);
  const handle = (doc.alsoKnownAs ?? []).find((a: string) => a.startsWith('at://'))?.slice(5) ?? input;
  return { did, pds: pds.replace(/\/+$/, ''), handle };
}

const rkey = (uri: string) => uri.split('/').pop()!;
const postUrl = (uri: string) => {
  const m = uri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/);
  return m ? `https://bsky.app/profile/${m[1]}/post/${m[2]}` : null;
};

function postObject(text: string, uri: string, author?: string, record?: any) {
  const alts = (record?.embed?.images ?? record?.embed?.media?.images ?? []).map((i: any) => i.alt).filter(Boolean);
  const link = record?.embed?.external?.uri;
  const tags = (record?.facets ?? []).flatMap((f: any) => f.features ?? []).filter((x: any) => x.tag).map((x: any) => x.tag);
  return {
    name: text.slice(0, 120) || link || postUrl(uri),
    text,
    url: postUrl(uri),
    author,
    media: alts,
    link: link || undefined,
    tags,
  };
}

export function ownPostRow(rec: any, handle: string) {
  const v = rec.value ?? {};
  return {
    source_id: `post-${rkey(rec.uri)}`,
    type: 'CreateAction',
    source: 'bluesky',
    additionalType: v.reply ? 'Reply' : 'Post',
    agent: { name: handle },
    object: { ...postObject(v.text ?? '', rec.uri, handle, v), inReplyTo: v.reply?.parent?.uri ? postUrl(v.reply.parent.uri) ?? true : undefined },
    end_time: iso(v.createdAt),
  };
}

/** A repost or like of someone else's post, with that post's text when the AppView has it. */
export function subjectRow(kind: 'repost' | 'like', rec: any, post: any) {
  const subject = rec.value?.subject?.uri ?? '';
  return {
    source_id: `${kind}-${rkey(rec.uri)}`,
    type: kind === 'like' ? 'LikeAction' : 'ShareAction',
    source: 'bluesky',
    agent: { name: post?.author?.handle },
    object: postObject(post?.record?.text ?? '', subject, post?.author?.handle, post?.record),
    end_time: iso(rec.value?.createdAt),
  };
}

export function bookmarkRow(b: any) {
  const post = b.item ?? {};
  const uri = b.subject?.uri ?? post.uri ?? '';
  return {
    source_id: `bookmark-${shortHash(uri)}`,
    type: 'BookmarkAction',
    source: 'bluesky',
    agent: { name: post.author?.handle },
    object: postObject(post.record?.text ?? '', uri, post.author?.handle, post.record),
    end_time: iso(b.createdAt ?? post.indexedAt),
  };
}

async function postsByUri(uris: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  for (let i = 0; i < uris.length; i += 25) {
    const p = new URLSearchParams();
    for (const u of uris.slice(i, i + 25)) p.append('uris', u);
    const res = await getJson<any>(`${APPVIEW}/xrpc/app.bsky.feed.getPosts?${p}`).catch(() => null);
    for (const post of res?.posts ?? []) out.set(post.uri, post);
  }
  return out;
}

async function session(creds: Record<string, string>) {
  return getJson<any>(`${creds.pds}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: creds.did, password: creds.appPassword }),
  });
}

export const bluesky: Connector = {
  id: 'bluesky',
  displayName: 'Bluesky',
  description: 'Posts, replies, reposts, likes and bookmarks',
  kind: 'api',
  dbPath: 'bluesky/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://bsky.app/settings/app-passwords',
    instructions: [
      'Open Settings > Privacy and security > App passwords and add one named "otso".',
      'Enter your handle (for example you.bsky.social) and that app password.',
    ],
    fields: [
      { name: 'handle', label: 'Handle', placeholder: 'you.bsky.social' },
      { name: 'appPassword', label: 'App password', secret: true, placeholder: 'xxxx-xxxx-xxxx-xxxx' },
    ],
    async verify(creds) {
      const id = await resolveIdentity(creds.handle);
      creds.did = id.did;
      creds.pds = id.pds;
      const s = await session(creds).catch(() => null);
      if (!s?.accessJwt) throw new Error('Bluesky did not accept the app password');
      return `@${s.handle ?? id.handle}`;
    },
  },

  async sync({ store, credentials, full, log }) {
    const { did, pds } = credentials.did && credentials.pds ? credentials : { ...(await resolveIdentity(credentials.handle)) };
    const handle = credentials.handle?.replace(/^@/, '') ?? did;
    const known = store.db.prepare('SELECT 1 FROM events WHERE source_id = ?');
    const stats: RunStats = {};
    const counts: Record<string, number> = {};

    /** Page through one collection newest first; stop at a page with nothing new. */
    async function* records(collection: string, prefix: string) {
      let cursor: string | undefined;
      do {
        const p = new URLSearchParams({ repo: did, collection, limit: String(PAGE) });
        if (cursor) p.set('cursor', cursor);
        const res = await getJson<any>(`${pds}/xrpc/com.atproto.repo.listRecords?${p}`);
        const recs: any[] = res?.records ?? [];
        const fresh = recs.filter((r) => full || !known.get(`${prefix}-${rkey(r.uri)}`));
        if (fresh.length) yield fresh;
        if (!full && recs.length && !fresh.length) return;
        cursor = recs.length ? res?.cursor : undefined;
      } while (cursor);
    }

    for await (const recs of records('app.bsky.feed.post', 'post')) {
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, recs.map((r) => ownPostRow(r, handle))));
      counts.posts = (counts.posts ?? 0) + recs.length;
    }
    for (const kind of ['repost', 'like'] as const) {
      for await (const recs of records(`app.bsky.feed.${kind}`, kind)) {
        const posts = await postsByUri(recs.map((r) => r.value?.subject?.uri).filter(Boolean));
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, recs.map((r) => subjectRow(kind, r, posts.get(r.value?.subject?.uri)))));
        counts[`${kind}s`] = (counts[`${kind}s`] ?? 0) + recs.length;
      }
    }

    // Bookmarks are private: they need a session, through the PDS's AppView proxy.
    if (credentials.appPassword) {
      try {
        const s = await session({ ...credentials, did, pds });
        let cursor: string | undefined;
        do {
          const p = new URLSearchParams({ limit: '100' });
          if (cursor) p.set('cursor', cursor);
          const res = await getJson<any>(`${pds}/xrpc/app.bsky.bookmark.getBookmarks?${p}`, {
            headers: { Authorization: `Bearer ${s.accessJwt}`, 'atproto-proxy': 'did:web:api.bsky.app#bsky_appview' },
          });
          const rows = (res?.bookmarks ?? []).map(bookmarkRow);
          const fresh = rows.filter((r: any) => full || !known.get(r.source_id));
          addStats(stats, 'events', store.upsert(EVENTS_TABLE, fresh));
          counts.bookmarks = (counts.bookmarks ?? 0) + fresh.length;
          if (!full && rows.length && !fresh.length) break;
          cursor = rows.length ? res?.cursor : undefined;
        } while (cursor);
      } catch (err: any) {
        log(`Bookmarks skipped: ${err?.message ?? err}`);
      }
    }

    log(Object.entries(counts).map(([k, n]) => `${n.toLocaleString()} ${k}`).join(', ') || 'Nothing new');
    return stats;
  },
};
