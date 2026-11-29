import { EVENTS_TABLE } from '../core/chronicle.js';
import { getJson } from '../core/http.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, htmlToText } from './util.js';

/**
 * Micro.blog posts and bookmarks with an app token.
 *
 * Posts come from Micropub's q=source, which returns your blog's own
 * Markdown for every post (including drafts and pages Micro.blog hosts),
 * newest first. Bookmarks come from /posts/bookmarks. Later syncs stop at
 * the first post or bookmark already stored; `--full` re-reads everything,
 * which also picks up edits to old posts.
 */

const API = 'https://micro.blog';
const PAGE = 100;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const first = (v: any) => (Array.isArray(v) ? v[0] : v);

export function postRow(item: any) {
  const p = item?.properties ?? {};
  const url = first(p.url) ?? first(p.uid) ?? null;
  const content = first(p.content);
  const text = typeof content === 'string' ? content : (content?.markdown ?? content?.value ?? (content?.html ? htmlToText(content.html) : ''));
  const title = first(p.name);
  const status = first(p['post-status']) ?? 'published';
  return {
    source_id: `microblog-post-${url ?? first(p.published)}`,
    type: 'CreateAction',
    source: 'microblog',
    additionalType: title ? 'Article' : 'Note',
    name: title || text.split('\n')[0].slice(0, 120) || 'Post',
    text,
    startTime: iso(first(p.published)),
    endTime: iso(first(p.updated)),
    actionStatus: status,
    object: { url, keywords: p.category ?? [], photos: p.photo ?? undefined },
  };
}

export function bookmarkRow(item: any) {
  const text = htmlToText(item.content_html ?? item.content_text ?? '');
  return {
    source_id: `microblog-bookmark-${item.id}`,
    type: 'BookmarkAction',
    source: 'microblog',
    additionalType: 'Bookmark',
    name: item.title || item._microblog?.title || text.split('\n')[0].slice(0, 120) || item.url,
    description: text,
    startTime: iso(item.date_published),
    object: { url: item.url, keywords: item.tags ? String(item.tags).split(/,\s*/) : [] },
  };
}

export const microblog: Connector = {
  id: 'microblog',
  displayName: 'Micro.blog',
  description: 'Your posts and bookmarks',
  kind: 'api',
  dbPath: 'microblog/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://micro.blog/account/apps',
    instructions: ['Open micro.blog/account/apps, enter a name (e.g. otso) under App tokens and click "Generate Token", then copy it.'],
    fields: [{ name: 'accessToken', label: 'App token', secret: true }],
    async verify(creds) {
      const me = await getJson<any>(`${API}/account/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: creds.accessToken }).toString(),
      });
      if (!me?.username) throw new Error('Micro.blog did not accept the token');
      return me.username;
    },
  },

  async sync({ store, credentials, full, log }) {
    const headers = auth(credentials.accessToken);
    const stored = (id: string) => !!store.db.query('SELECT 1 FROM events WHERE source_id = ?').get(id);
    const stats: RunStats = {};

    let posts = 0;
    for (let offset = 0; ; offset += PAGE) {
      const res = await getJson<any>(`${API}/micropub?q=source&limit=${PAGE}&offset=${offset}`, { headers });
      const rows = (res?.items ?? []).map(postRow);
      const fresh = full ? rows : rows.filter((r: any) => !stored(r.source_id));
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, fresh));
      posts += fresh.length;
      if (rows.length < PAGE || fresh.length < rows.length) break;
    }

    let bookmarks = 0;
    let before: string | null = null;
    for (;;) {
      const res: any = await getJson(`${API}/posts/bookmarks${before ? `?before_id=${before}` : ''}`, { headers });
      const items: any[] = res?.items ?? [];
      const rows = items.map(bookmarkRow);
      const fresh = full ? rows : rows.filter((r) => !stored(r.source_id));
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, fresh));
      bookmarks += fresh.length;
      if (!items.length || fresh.length < rows.length) break;
      const next = String(items[items.length - 1].id);
      if (next === before) break;
      before = next;
    }
    log(`${posts.toLocaleString()} posts and ${bookmarks.toLocaleString()} bookmarks${full ? '' : ' new'}`);
    return stats;
  },
};
