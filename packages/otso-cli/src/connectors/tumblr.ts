import { EVENTS_TABLE, type TableDef } from '../core/chronicle.js';
import { openArchive } from '../core/archive.js';
import type { Archive } from '../core/archive.js';
import type { ChronicleStore } from '../core/chronicle.js';
import { syncLikes, tumblrAuth } from './tumblr-likes.js';
import type { Connector, RunStats } from './types.js';
import { addStats, decodeEntities, htmlToText } from './util.js';

/**
 * The posts you liked come from the API (tumblr-likes.ts); your own posts
 * come from the export read here.
 *
 * Tumblr's "Export blog" download: one zip per blog, holding posts.zip (an
 * HTML page per post, posts/html/<id>.html, plus html/submissions/), the
 * post images under media/, and conversations.zip. The pages carry no blog
 * name, post type or URL, so those are worked out from the page itself and
 * from the conversation file names.
 *
 * The export also holds private posts and drafts, with nothing to tell them
 * from public ones. If the blog was ever copied to WordPress with its Tumblr
 * importer, that site's export files do say (wordpressStatuses below). A post
 * with no known status is labeled private by the query in sources.toml.
 */

export const POSTS: TableDef = {
  name: 'posts',
  key: 'id',
  columns: ['id', 'blog', 'type', 'created_at', 'timestamp', 'title', 'text', 'html', 'tags', 'media', 'link', 'reblogged_from'],
};

/**
 * A post's WordPress status (publish, private, draft...). Kept out of POSTS,
 * whose upserts overwrite every column they list, so importing the blog export
 * again leaves it alone; and out of the connector's tables, which are counted
 * one by one for `otso status`.
 */
const POST_STATUS: TableDef = { name: 'posts', key: 'id', columns: ['id', 'status'] };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * "April 26th, 2009 1:28pm", in the blog's time zone, which the export
 * doesn't name. Read it as this Mac's local time; the raw text is kept too.
 */
export function parseTumblrTime(raw: string): string | null {
  const m = raw.trim().match(/^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,\s*(\d{4})\s+(\d{1,2}):(\d{2})\s*([ap]m)$/i);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  let hour = Number(m[4]) % 12;
  if (m[6].toLowerCase() === 'pm') hour += 12;
  const d = new Date(Number(m[3]), month, Number(m[2]), hour, Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Older posts come double-escaped ("&amp;hellip;"); undo one level first. */
function unescapeTwice(s: string): string {
  return /&amp;(#?[a-z0-9]+);/i.test(s) ? s.replace(/&amp;(#?[a-z0-9]+);/gi, '&$1;') : s;
}

export function parsePostHtml(id: string, page: string, opts: { submission?: boolean } = {}) {
  const body = page.match(/<body>([\s\S]*?)<div id="footer">/)?.[1] ?? page.match(/<body>([\s\S]*?)<\/body>/)?.[1] ?? '';
  const footer = page.match(/<div id="footer">([\s\S]*?)<\/div>/)?.[1] ?? '';
  const timestamp = decodeEntities(footer.match(/<span id="timestamp">([\s\S]*?)<\/span>/)?.[1] ?? '').trim();
  const tags = [...footer.matchAll(/<span class="tag">([\s\S]*?)<\/span>/g)].map((t) => decodeEntities(t[1]).trim()).filter(Boolean);
  const html = unescapeTwice(body.trim());
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1];
  // Submissions, and some old quotes, hold their markup escaped.
  const escaped = opts.submission || (!/<[a-z]/i.test(html) && /&lt;\/?[a-z]/i.test(html));
  const markup = escaped ? decodeEntities(html) : html;
  const text = htmlToText(markup);
  const media = [...new Set([...html.matchAll(/(?:src|href)="(?:\.\.\/)+media\/([^"]+)"/g)].map((m) => m[1]))];
  const link = html.match(/<a\s[^>]*href="\s*(https?:[^"]+?)\s*"/)?.[1] ?? null;
  const reblog = html.match(/<a\s[^>]*href="([^"]+)"[^>]*class="tumblr_blog"/)?.[1] ?? html.match(/class="tumblr_blog"[^>]*href="([^"]+)"/)?.[1] ?? null;

  const lead = html.replace(/^\s+/, '');
  const type = opts.submission
    ? 'submission'
    : h1 !== undefined || /^<(p|h2|ul|ol|figure)\b/i.test(lead)
      ? 'text'
      : /^<(iframe|embed|object|video|audio)\b/i.test(lead)
        ? 'video'
        : /^<(img|a)\b/i.test(lead)
          ? 'photo'
          : /^[^<]/.test(lead)
            ? 'quote'
            : 'other';

  // A reblog opens with "<other blog>:"; title it by what follows.
  const titleText = htmlToText(markup.replace(/<a\s[^>]*class="tumblr_blog"[^>]*>[\s\S]*?<\/a>:?/g, ''));
  const firstLine = (titleText || text).split('\n').find((l) => l.trim() && !/^[:\s]*$/.test(l)) ?? '';
  return {
    id,
    type,
    created_at: parseTumblrTime(timestamp),
    timestamp,
    title: (h1 ? htmlToText(h1) : firstLine).slice(0, 200),
    text,
    html,
    tags,
    media,
    link,
    reblogged_from: reblog,
  };
}

/**
 * Conversation files are named convo_<id>_<blog>_<other>.html (blog names
 * can't contain "_"); the blog in every one of them is the exporting blog.
 */
export function blogFromConversations(files: string[]): string | null {
  const counts = new Map<string, number>();
  const names = files.map((f) => f.split('/').pop()!).filter((f) => /^convo_\d+_.+\.html$/.test(f));
  for (const f of names) {
    for (const part of new Set(f.replace(/\.html$/, '').split('_').slice(2))) counts.set(part, (counts.get(part) ?? 0) + 1);
  }
  const all = [...counts].filter(([, n]) => n === names.length).map(([name]) => name);
  return all.length === 1 && /^[a-z0-9-]{1,32}$/i.test(all[0]) ? all[0].toLowerCase() : null;
}

/** The download nests posts.zip and conversations.zip; also accept them already unpacked. */
async function withNested<T>(archive: Archive, fn: (archives: Archive[]) => Promise<T>): Promise<T> {
  const nested: Archive[] = [];
  try {
    for (const z of archive.find(/(^|\/)(posts|conversations)\.zip$/i)) nested.push(await openArchive(archive.abs(z)));
    return await fn([archive, ...nested]);
  } finally {
    for (const a of nested) await a.dispose();
  }
}

/**
 * Tumblr post id -> status, from a WordPress export (WXR) of a site filled by
 * WordPress's Tumblr importer, which keeps each post's Tumblr id in a
 * tumblr_<blog>_id field.
 */
export function wordpressStatuses(xml: string): Map<string, string> {
  const statuses = new Map<string, string>();
  const value = (s: string | undefined) => (s ?? '').replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1').trim();
  const field = (item: string, name: string) => value(item.match(new RegExp(`<wp:${name}>([\\s\\S]*?)</wp:${name}>`))?.[1]);
  // A post's own text could contain any of the tags matched below.
  const bare = xml.replace(/<(content|excerpt):encoded>[\s\S]*?<\/\1:encoded>/g, '');
  for (const [, item] of bare.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    if (field(item, 'post_type') === 'attachment') continue;
    let status = field(item, 'status');
    if (!status) continue;
    if (status === 'publish' && field(item, 'post_password')) status = 'password';
    for (const [, meta] of item.matchAll(/<wp:postmeta>([\s\S]*?)<\/wp:postmeta>/g)) {
      const id = field(meta, 'meta_value');
      if (!/^tumblr_.+_id$/.test(field(meta, 'meta_key')) || !/^\d+$/.test(id)) continue;
      // Imported twice with different statuses: keep the one that isn't public.
      if (status !== 'publish' || !statuses.has(id)) statuses.set(id, status);
    }
  }
  return statuses;
}

/** Sets the status of posts already in the archive; returns how many of `statuses` those are. */
function saveStatuses(store: ChronicleStore, statuses: Map<string, string>): number {
  const update = store.db.prepare('UPDATE posts SET status = ? WHERE id = ?');
  let matched = 0;
  store.db.transaction(() => {
    for (const [id, status] of statuses) matched += update.run(status, id).changes;
  })();
  return matched;
}

export const tumblr: Connector = {
  id: 'tumblr',
  displayName: 'Tumblr',
  description: 'Posts you liked, plus your own from a blog export',
  kind: 'api',
  dbPath: 'tumblr/chronicle/chronicle.db',
  tables: [POSTS, EVENTS_TABLE],

  auth: tumblrAuth,
  sync: syncLikes,

  exportGuide: {
    url: 'https://www.tumblr.com/settings/blog/',
    steps: [
      'Open the blog\'s settings and scroll to "Export"',
      'Click "Export <blog>"; Tumblr emails you when the zip is ready',
      'Download the zip (one per blog) and run otso ingest tumblr <zip>',
    ],
    filePatterns: ['*.zip'],
    wait: 'a few minutes to a day',
  },

  async ingest({ store, log }, archive) {
    const stats: RunStats = {};
    await withNested(archive, async (archives) => {
      const blog = blogFromConversations(archives.flatMap((a) => a.files));
      const rows: any[] = [];
      const seen = new Set<string>();
      for (const a of archives) {
        for (const file of a.find(/(^|\/)html\/(submissions\/)?\d+\.html$/)) {
          const id = file.match(/(\d+)\.html$/)![1];
          if (seen.has(id)) continue;
          seen.add(id);
          rows.push({ ...parsePostHtml(id, await a.readText(file), { submission: file.includes('/submissions/') }), blog });
        }
      }
      const statuses = new Map<string, string>();
      for (const file of archive.find(/\.xml$/i)) {
        const xml = await archive.readText(file);
        if (!/xmlns:wp="[^"]*wordpress\.org\/export/.test(xml)) continue;
        for (const [id, status] of wordpressStatuses(xml)) {
          if (status !== 'publish' || !statuses.has(id)) statuses.set(id, status);
        }
      }
      if (!rows.length && !statuses.size) {
        throw new Error('No posts/html/<id>.html pages found; is this a Tumblr blog export (or a WordPress export of a blog imported from Tumblr)?');
      }
      store.ensureTable(POST_STATUS);
      if (rows.length) {
        addStats(stats, 'posts', store.upsert(POSTS, rows));
        log(`${rows.length} posts${blog ? ` from ${blog}` : ''}`);
      }
      if (statuses.size) {
        const matched = saveStatuses(store, statuses);
        if (!rows.length) addStats(stats, 'posts', { inserted: 0, updated: matched });
        log(`${matched.toLocaleString()} of the ${statuses.size.toLocaleString()} posts in the WordPress export are in your archive; saved whether each is public`);
      }
      const { n } = store.db.query('SELECT COUNT(*) AS n FROM posts WHERE status IS NULL').get() as { n: number };
      if (n) log(`${n.toLocaleString()} posts have no known status, so they are labeled private`);
    });
    return stats;
  },
};
