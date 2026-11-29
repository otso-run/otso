import { query } from '$lib/search/pool';
import { dayStart, onThisDay, toEntry, type Entry, type OnThisDayYear } from './v1/entries';

export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface Day {
  date: string;
  /** Everything recorded that day, which can be more than `entries` holds. */
  total: number;
  sources: { source: string; count: number }[];
  /** In the order they happened. */
  entries: Entry[];
  /** The same day in earlier years, when asked for. */
  years?: OnThisDayYear[];
}

/**
 * Everything from one local day. Both reads are ranges of the (ts) index on
 * the map table, so a day costs the same whatever the size of the archive.
 */
export async function readDay(date: string, tzOffsetMinutes: number, limit: number, perYear = 0): Promise<Day | null> {
  const [year, month, day] = date.split('-').map(Number);
  const start = dayStart(year, month, day, tzOffsetMinutes);
  if (start === null) return null;
  const end = start + 86400;

  const [sources, rows, years] = await Promise.all([
    query<{ source: string; count: number }[]>(
      'SELECT source, COUNT(*) AS count FROM search_entry_map WHERE ts >= ? AND ts < ? GROUP BY source ORDER BY count DESC',
      [start, end]
    ),
    query<Parameters<typeof toEntry>[0][]>(
      `SELECT search_entries.content_rowid AS id, search_entries.source, search_entries.entry_type,
              search_entries.title, substr(search_entries.content, 1, 200) AS snippet,
              search_entries.ts, search_entries.url
       FROM (SELECT rowid AS r, ts FROM search_entry_map WHERE ts >= ? AND ts < ? ORDER BY ts ASC LIMIT ?) page
       CROSS JOIN search_entries ON search_entries.rowid = page.r
       ORDER BY page.ts ASC`,
      [start, end, limit]
    ),
    perYear > 0 ? onThisDay(date, tzOffsetMinutes, perYear) : Promise.resolve(undefined)
  ]);

  return {
    date,
    total: sources.reduce((sum, s) => sum + s.count, 0),
    sources,
    entries: rows.map(toEntry),
    ...(years ? { years } : {})
  };
}

/** How much was recorded on each day of a month: one number per day, the first day first. */
export async function readMonth(month: string, tzOffsetMinutes: number): Promise<number[]> {
  const [year, m] = month.split('-').map(Number);
  const start = dayStart(year, m, 1, tzOffsetMinutes)!;
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const rows = await query<{ day: number; count: number }[]>(
    `SELECT CAST((ts - ?) / 86400 AS INTEGER) AS day, COUNT(*) AS count FROM search_entry_map
     WHERE ts >= ? AND ts < ? GROUP BY day`,
    [start, start, start + days * 86400]
  );
  const counts = new Array<number>(days).fill(0);
  for (const row of rows) if (row.day >= 0 && row.day < days) counts[row.day] = row.count;
  return counts;
}
