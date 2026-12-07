import { query } from '$lib/search/pool';
import { isoDate } from './http';
import { isPhotoSource } from '$lib/photos';

/** One search result or timeline entry, as the API returns it. */
export interface Entry {
  id: number;
  source: string;
  type: string;
  title: string;
  snippet: string;
  date: string | null;
  url: string | null;
  /** The picture, for Apple Photos and Google Photos entries: a path on this server, fetched with the same token. */
  image: string | null;
}

/** Where the API serves a photo entry's picture. */
export function imagePath(source: string, externalId: string | null | undefined): string | null {
  return isPhotoSource(source) && externalId ? `/api/v1/photos/${source}/${encodeURIComponent(externalId)}` : null;
}

const escapeText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The backend's snippet is raw text with matches wrapped in <mark>. The API
 * escapes everything else, so a client can trust that <mark> and </mark> are
 * the only tags and unescape &amp; &lt; &gt; for the rest.
 */
export function cleanSnippet(raw: string): string {
  return raw
    .split(/(<\/?mark>)/)
    .map((part) => (part === '<mark>' || part === '</mark>' ? part : escapeText(part)))
    .join('');
}

export function toEntry(row: {
  id: number;
  source: string;
  entry_type: string;
  title?: string | null;
  snippet?: string | null;
  ts: number;
  url?: string | null;
  external_id?: string | null;
}): Entry {
  return {
    id: row.id,
    source: row.source,
    type: row.entry_type,
    title: row.title ?? '',
    snippet: cleanSnippet(row.snippet ?? ''),
    date: isoDate(row.ts),
    url: row.url || null,
    image: imagePath(row.source, row.external_id)
  };
}

/** Local midnight of `month`/`day` in `year`, as epoch seconds; null when the day doesn't exist that year. */
export function dayStart(year: number, month: number, day: number, tzOffsetMinutes: number): number | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1) return null; // 29 February in a common year
  return d.getTime() / 1000 - tzOffsetMinutes * 60;
}

export interface OnThisDayYear {
  year: number;
  count: number;
  entries: Entry[];
}

/**
 * Entries from the same day in earlier years, oldest year first. Each year is
 * one ranged read of the (ts) index on the map table, so it stays quick on a
 * large archive.
 */
export async function onThisDay(date: string, tzOffsetMinutes: number, perYear: number): Promise<OnThisDayYear[]> {
  const [year, month, day] = date.split('-').map(Number);
  const first = await query<{ ts: number | null }>('SELECT MIN(ts) AS ts FROM search_entry_map WHERE ts > 0', [], 'get');
  if (!first?.ts) return [];
  const firstYear = new Date(first.ts * 1000).getUTCFullYear();

  const years: number[] = [];
  for (let y = year - 1; y >= firstYear; y--) years.push(y);

  const found = await Promise.all(
    years.map(async (y): Promise<OnThisDayYear | null> => {
      const start = dayStart(y, month, day, tzOffsetMinutes);
      if (start === null) return null;
      const end = start + 86400;
      const [count, rows] = await Promise.all([
        query<{ n: number }>('SELECT COUNT(*) AS n FROM search_entry_map WHERE ts >= ? AND ts < ?', [start, end], 'get'),
        query<Parameters<typeof toEntry>[0][]>(
          `SELECT search_entries.content_rowid AS id, search_entries.source, search_entries.entry_type,
                  search_entries.title, substr(search_entries.content, 1, 200) AS snippet,
                  search_entries.ts, search_entries.url, search_entries.external_id
           FROM (SELECT rowid AS r, ts FROM search_entry_map WHERE ts >= ? AND ts < ? ORDER BY ts ASC LIMIT ?) page
           CROSS JOIN search_entries ON search_entries.rowid = page.r
           ORDER BY page.ts ASC`,
          [start, end, perYear]
        )
      ]);
      if (!count?.n) return null;
      return { year: y, count: count.n, entries: rows.map(toEntry) };
    })
  );
  return found.filter((y): y is OnThisDayYear => y !== null).sort((a, b) => a.year - b.year);
}
