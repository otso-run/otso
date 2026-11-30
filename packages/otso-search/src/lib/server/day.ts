import { query } from '$lib/search/pool';
import { dayStart, onThisDay, toEntry, type Entry, type OnThisDayYear } from './v1/entries';

export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface Day {
  date: string;
  /** Everything recorded that day, which can be more than `entries` holds. */
  total: number;
  sources: { source: string; count: number }[];
  /** In the order they happened. With a `DayPick`, the last `limit` of the day or those around a moment, still in that order. */
  entries: Entry[];
  /** The same day in earlier years, when asked for. */
  years?: OnThisDayYear[];
}

/** Which records of a busy day to send: the first (the default), the last, or those nearest a moment. */
export interface DayPick {
  latest?: boolean;
  /** Skip this many from the start, to page through a busy day. */
  offset?: number;
  /** Unix seconds; half the records from before or at it, half from after. */
  around?: number;
}

/** A day as the reader's clock has it: 23 or 25 hours long when the clocks change. */
export interface DayRange {
  start: number;
  end: number;
}

/** The day's edges at a fixed offset from UTC, for a caller that sent no edges of its own. */
export function fixedRange(date: string, tzOffsetMinutes: number): DayRange | null {
  const [year, month, day] = date.split('-').map(Number);
  const start = dayStart(year, month, day, tzOffsetMinutes);
  return start === null ? null : { start, end: start + 86400 };
}

const HOUR = 3600;

/**
 * A day's own edges, its two local midnights in epoch seconds, as a caller sends
 * them so the day is 23 or 25 hours when the clocks change. Null when they are
 * not the two ends of one day on that date (give or take any time zone).
 */
export function edgesRange(date: string, startRaw: string | null, endRaw: string | null): DayRange | null {
  const start = Number(startRaw);
  const end = Number(endRaw);
  const length = end - start;
  if (!Number.isInteger(start) || !Number.isInteger(end) || length < 22 * HOUR || length > 26 * HOUR) return null;
  const utc = fixedRange(date, 0);
  if (!utc || Math.abs(start - utc.start) > 15 * HOUR) return null;
  return { start, end };
}

/**
 * Everything from one local day. Both reads are ranges of the (ts) index on
 * the map table, so a day costs the same whatever the size of the archive.
 */
export async function readDay(
  date: string,
  range: DayRange,
  tzOffsetMinutes: number,
  limit: number,
  perYear = 0,
  pick: DayPick = {}
): Promise<Day> {
  const { start, end } = range;
  const ids = 'SELECT rowid AS r, ts FROM search_entry_map WHERE ts >= ? AND ts < ?';
  // Each half is its own ranged read of the (ts) index, so a busy day costs the same.
  const [page, params] =
    pick.around !== undefined
      ? [
          `SELECT * FROM (${ids} AND ts <= ? ORDER BY ts DESC LIMIT ?) UNION ALL SELECT * FROM (${ids} AND ts > ? ORDER BY ts ASC LIMIT ?)`,
          [start, end, pick.around, Math.ceil(limit / 2), start, end, pick.around, Math.floor(limit / 2)]
        ]
      : [`${ids} ORDER BY ts ${pick.latest ? 'DESC' : 'ASC'} LIMIT ? OFFSET ?`, [start, end, limit, pick.offset ?? 0]];

  const [sources, rows, years] = await Promise.all([
    query<{ source: string; count: number }[]>(
      'SELECT source, COUNT(*) AS count FROM search_entry_map WHERE ts >= ? AND ts < ? GROUP BY source ORDER BY count DESC',
      [start, end]
    ),
    query<Parameters<typeof toEntry>[0][]>(
      `SELECT search_entries.content_rowid AS id, search_entries.source, search_entries.entry_type,
              search_entries.title, substr(search_entries.content, 1, 200) AS snippet,
              search_entries.ts, search_entries.url, search_entries.external_id
       FROM (${page}) page
       CROSS JOIN search_entries ON search_entries.rowid = page.r
       ORDER BY page.ts ASC`,
      params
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

/**
 * How much was recorded on each day of a month, the first day first.
 * `edges` are the local midnights that bound the days, one more than there
 * are days; each count is one ranged read of the (ts) index.
 */
export async function readMonth(edges: number[]): Promise<number[]> {
  const counts = await Promise.all(
    edges.slice(0, -1).map((start, i) =>
      query<{ n: number }>('SELECT COUNT(*) AS n FROM search_entry_map WHERE ts >= ? AND ts < ?', [start, edges[i + 1]], 'get')
    )
  );
  return counts.map((row) => row?.n ?? 0);
}

/** The midnights of a month at a fixed offset from UTC. */
export function fixedEdges(month: string, tzOffsetMinutes: number): number[] {
  const [year, m] = month.split('-').map(Number);
  const start = dayStart(year, m, 1, tzOffsetMinutes)!;
  const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return Array.from({ length: days + 1 }, (_, i) => start + i * 86400);
}
