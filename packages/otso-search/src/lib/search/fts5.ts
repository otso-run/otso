import { statSync } from 'fs';
import { DB_PATH, query } from './pool';
import { makeSnippet, queryTerms, SNIPPET_SOURCE_CHARS } from './snippet';
import type { SearchBackend, SearchResponse, StatsResponse, TimelineResponse, DateRange, DocumentResponse } from './types';

/**
 * Source-specific details (author, tags, reading progress, …) the indexer
 * keeps beside each entry. Indexes built before the column existed have none.
 */
async function getMetadata(id: number): Promise<Record<string, unknown> | null> {
  try {
    const row = await query<{ metadata: string | null } | undefined>(
      'SELECT metadata FROM search_entry_map WHERE rowid = ?',
      [id],
      'get'
    );
    return row?.metadata ? JSON.parse(row.metadata) : null;
  } catch {
    return null;
  }
}

// search_entry_map holds one small row per entry, with the same rowid as its
// search_entries row (the indexer numbers both from the same counter). Its
// columns are indexed, while the FTS table's source/ts/month columns can only
// be read by fetching each row's full text. So filtering, sorting by date and
// counting all go through the map, and search_entries is only asked for the
// text match and for the rows actually returned.
//
// CROSS JOIN keeps SQLite from reordering the join: the text match has to run
// first, then each match looks up its map row by rowid. Without statistics the
// planner sometimes starts from the map and runs the match once per row.
const FTS_JOIN_MAP = 'search_entries CROSS JOIN search_entry_map m ON m.rowid = search_entries.rowid';

const RESULT_COLUMNS = `
  search_entries.source,
  search_entries.entry_type,
  search_entries.title,
  search_entries.ts,
  search_entries.content_rowid as id,
  search_entries.event_id,
  search_entries.external_id,
  search_entries.url,
  search_entries.category`;

/**
 * Each word becomes a prefix term: `new york` matches "newer yorkshire". A
 * single character stays a whole word, because a one-letter prefix matches a
 * large share of the archive and takes around a second to rank.
 */
function toFtsQuery(text: string): string {
  return text
    .trim()
    .split(/\s+/)
    .map(term => ([...term].length > 1 ? `${term}*` : term))
    .join(' ');
}

/** Source and date filters as conditions on the map table (aliased `m`). */
function mapFilters(sources?: string[], dateRange?: DateRange): { clauses: string[]; params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (sources && sources.length > 0) {
    clauses.push(`m.source IN (${sources.map(() => '?').join(',')})`);
    params.push(...sources);
  }

  if (dateRange) {
    // Convert YYYY-MM to unix timestamps
    const [startYear, startMonth] = dateRange.start.split('-').map(Number);
    const startTs = Math.floor(new Date(Date.UTC(startYear, startMonth - 1, 1)).getTime() / 1000);
    const [endYear, endMonth] = dateRange.end.split('-').map(Number);
    const endTs = Math.floor(new Date(Date.UTC(endYear, endMonth, 1)).getTime() / 1000) - 1;
    clauses.push('m.ts >= ? AND m.ts <= ?');
    params.push(startTs, endTs);
  }

  return { clauses, params };
}

/**
 * The rowids of one page of entries, newest first, for browsing without a
 * query. Entries with the same timestamp are ordered by rowid so pages don't
 * overlap; the direction is whichever the index being walked already has.
 */
function browsePage(
  sources: string[] | undefined,
  dateRange: DateRange | undefined,
  limit: number,
  offset: number
): { sql: string; params: (string | number)[]; tiebreak: 'ASC' | 'DESC' } {
  const date = mapFilters(undefined, dateRange);

  if (!sources || sources.length === 0) {
    // One walk down the (ts DESC) index
    const where = date.clauses.length > 0 ? 'WHERE ' + date.clauses.join(' AND ') : '';
    return {
      sql: `
        SELECT m.rowid as map_rowid, m.ts as map_ts
        FROM search_entry_map m
        ${where}
        ORDER BY m.ts DESC, m.rowid ASC
        LIMIT ? OFFSET ?`,
      params: [...date.params, limit, offset],
      tiebreak: 'ASC'
    };
  }

  // Several sources can't be read newest-first from one index walk: SQLite
  // would collect every row of every source and sort them. So each source
  // gives its own newest rows, as many as the page could need, straight off
  // the (source, ts) index, and only those few are merged.
  const dateClause = date.clauses.length > 0 ? 'AND ' + date.clauses.join(' AND ') : '';
  const perSource = `
        SELECT * FROM (
          SELECT m.rowid as map_rowid, m.ts as map_ts
          FROM search_entry_map m
          WHERE m.source = ? ${dateClause}
          ORDER BY m.ts DESC, m.rowid DESC
          LIMIT ?
        )`;
  const params: (string | number)[] = [];
  for (const source of sources) params.push(source, ...date.params, limit + offset);
  return {
    sql: `
        SELECT map_rowid, map_ts FROM (${sources.map(() => perSource).join(' UNION ALL ')})
        ORDER BY map_ts DESC, map_rowid DESC
        LIMIT ? OFFSET ?`,
    params: [...params, limit, offset],
    tiebreak: 'DESC'
  };
}

// The index only changes when the indexer runs, so answers that don't depend
// on a query are kept until the database or its write-ahead log changes.
function indexVersion(): string {
  const parts: string[] = [];
  for (const file of [DB_PATH, `${DB_PATH}-wal`]) {
    try {
      const s = statSync(file);
      parts.push(`${s.mtimeMs}:${s.size}`);
    } catch {
      parts.push('-');
    }
  }
  return parts.join('|');
}

let fullTimeline: { version: string; data: TimelineResponse } | null = null;

export class FTS5Backend implements SearchBackend {
  readonly name = 'fts5';

  async search(text: string, limit = 100, sources?: string[], offset = 0, dateRange?: DateRange): Promise<SearchResponse> {
    const hasQuery = text.trim().length > 0;
    const { clauses, params } = mapFilters(sources, dateRange);
    const filtered = clauses.length > 0;

    if (hasQuery) {
      // FTS5 search path - use MATCH for full-text search
      const ftsQuery = toFtsQuery(text);
      const filterClause = filtered ? 'AND ' + clauses.join(' AND ') : '';

      // The three statements don't depend on each other, so they run side by
      // side on separate worker threads
      const [rows, facets, filteredTotal] = await Promise.all([
        // The start of each document comes back in place of a snippet, which
        // is then cut from it below (see snippet.ts for why)
        query<(SearchResponse['results'][number] & { content_length: number })[]>(`
          SELECT
            ${RESULT_COLUMNS},
            substr(search_entries.content, 1, ${SNIPPET_SOURCE_CHARS}) as snippet,
            length(search_entries.content) as content_length,
            bm25(search_entries) as rank
          FROM ${filtered ? FTS_JOIN_MAP : 'search_entries'}
          WHERE search_entries MATCH ?
          ${filterClause}
          ORDER BY rank
          LIMIT ? OFFSET ?
        `, [ftsQuery, ...params, limit, offset]),

        // Facet counts cover every match, whatever is filtered, so the other
        // sources stay on screen to switch to
        query<SearchResponse['facets']>(`
          SELECT m.source as source, COUNT(*) as count
          FROM ${FTS_JOIN_MAP}
          WHERE search_entries MATCH ?
          GROUP BY m.source
          ORDER BY count DESC
        `, [ftsQuery]),

        // The total is what paging runs out at, so it does follow the filters
        filtered
          ? query<{ count: number }>(`
              SELECT COUNT(*) as count
              FROM ${FTS_JOIN_MAP}
              WHERE search_entries MATCH ?
              ${filterClause}
            `, [ftsQuery, ...params], 'get')
          : null
      ]);

      const terms = queryTerms(text);
      const results = rows.map(({ content_length, ...row }) => ({
        ...row,
        snippet: makeSnippet(row.snippet, terms, content_length > SNIPPET_SOURCE_CHARS)
      }));

      const total = filteredTotal ? filteredTotal.count : facets.reduce((sum, f) => sum + f.count, 0);
      return { results, facets, total };
    }

    // No query - return recent entries sorted by timestamp (browsing mode).
    // The map picks the page from its indexes; only those rows are then
    // read from the FTS table.
    const filterClause = filtered ? 'WHERE ' + clauses.join(' AND ') : '';
    const page = browsePage(sources, dateRange, limit, offset);

    const [results, facets] = await Promise.all([
      query<SearchResponse['results']>(`
        SELECT
          ${RESULT_COLUMNS},
          substr(search_entries.content, 1, 200) as snippet,
          0 as rank
        FROM (${page.sql}) page
        CROSS JOIN search_entries ON search_entries.rowid = page.map_rowid
        ORDER BY page.map_ts DESC, page.map_rowid ${page.tiebreak}
      `, page.params),

      query<SearchResponse['facets']>(`
        SELECT m.source as source, COUNT(*) as count
        FROM search_entry_map m
        ${filterClause}
        GROUP BY m.source
        ORDER BY count DESC
      `, params)
    ]);

    const total = facets.reduce((sum, f) => sum + f.count, 0);
    return { results, facets, total };
  }

  async getStats(): Promise<StatsResponse> {
    // Use the search_entry_map table for efficient counting
    const [total, sources] = await Promise.all([
      query<{ count: number }>('SELECT COUNT(*) as count FROM search_entry_map', [], 'get'),
      query<{ name: string; count: number }[]>(`
        SELECT source as name, COUNT(*) as count
        FROM search_entry_map
        GROUP BY source
        ORDER BY count DESC
      `)
    ]);

    return { total: total.count, sources };
  }

  async getTimeline(text?: string, sources?: string[]): Promise<TimelineResponse> {
    const hasQuery = !!text?.trim();
    const hasSources = !!sources && sources.length > 0;

    // The whole-archive timeline is asked for on every page load and never
    // changes between index runs
    const version = !hasQuery && !hasSources ? indexVersion() : '';
    if (version && fullTimeline?.version === version) return fullTimeline.data;

    const { clauses, params } = mapFilters(sources);
    const allParams: (string | number)[] = [];
    if (hasQuery) {
      clauses.unshift('search_entries MATCH ?');
      allParams.push(toFtsQuery(text!));
    }
    allParams.push(...params);

    const from = hasQuery ? FTS_JOIN_MAP : 'search_entry_map m';
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    // month is pre-computed by the indexer
    const buckets = await query<{ month: string; source: string; count: number }[]>(`
      SELECT m.month as month, m.source as source, COUNT(*) as count
      FROM ${from}
      ${whereClause}
      GROUP BY m.month, m.source
      ORDER BY m.month ASC
    `, allParams);

    // Buckets arrive sorted by month, with undated entries (month '') first
    const firstDated = buckets.find(b => b.month);
    const minMonth = firstDated?.month ?? '';
    const maxMonth = firstDated ? buckets[buckets.length - 1].month : '';

    // Total per source, undated entries included
    const totals = new Map<string, number>();
    for (const b of buckets) totals.set(b.source, (totals.get(b.source) ?? 0) + b.count);
    const sourceTotals = [...totals.entries()]
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count);

    const data = { buckets, minMonth, maxMonth, sourceTotals };
    if (version) fullTimeline = { version, data };
    return data;
  }

  async getDocument(id: number): Promise<DocumentResponse | null> {
    try {
      const columns = `
          content_rowid as id,
          event_id,
          source,
          entry_type,
          action_type,
          object_type,
          title,
          content,
          ts,
          external_id,
          url,
          visibility,
          category,
          year,
          month`;
      // content_rowid is the entry's rowid, and only a rowid lookup is direct:
      // matching on the content_rowid column reads every row in the table
      const [byRowid, metadata] = await Promise.all([
        query<DocumentResponse | undefined>(`SELECT ${columns} FROM search_entries WHERE rowid = ?`, [id], 'get'),
        getMetadata(id)
      ]);
      let doc = byRowid;
      if (!doc || doc.id !== id) {
        // An index whose rowids don't line up: find it the slow way
        doc = await query<DocumentResponse | undefined>(
          `SELECT ${columns} FROM search_entries WHERE content_rowid = ?`,
          [id],
          'get'
        );
      }
      if (!doc) return null;
      return metadata ? { ...doc, metadata } : doc;
    } catch {
      return null;
    }
  }

  async isAvailable(): Promise<boolean> {
    try {
      await query('SELECT 1', [], 'get');
      return true;
    } catch {
      return false;
    }
  }
}
