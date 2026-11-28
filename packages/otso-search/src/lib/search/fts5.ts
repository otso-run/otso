import Database from 'better-sqlite3';
import path from 'path';
import { statSync } from 'fs';
import type { SearchBackend, SearchResponse, StatsResponse, TimelineResponse, DateRange, DocumentResponse } from './types';

// Path to Otso's FTS5 search database
// In dev: cwd is packages/otso-search, so ../../data/otso/search.db
// In production: adjust as needed
export const DB_PATH = process.env.OTSO_DATA_DIR
  ? path.join(process.env.OTSO_DATA_DIR, 'otso', 'search.db')
  : path.join(process.cwd(), '../../data/otso/search.db');

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH, { readonly: true });
    if (process.env.OTSO_SQLITE_JOURNAL !== 'delete') db.pragma('journal_mode = WAL');
    db.pragma('mmap_size = 268435456');
    db.pragma('cache_size = -32000');
  }
  return db;
}

/**
 * Source-specific details (author, tags, reading progress, …) the indexer
 * keeps beside each entry. Indexes built before the column existed have none.
 */
function getMetadata(database: Database.Database, id: number): Record<string, unknown> | null {
  try {
    const row = database.prepare('SELECT metadata FROM search_entry_map WHERE rowid = ?').get(id) as
      | { metadata: string | null }
      | undefined;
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

/** Each word becomes a prefix term: `new york` matches "newer yorkshire". */
function toFtsQuery(query: string): string {
  return query.trim().split(/\s+/).map(term => `${term}*`).join(' ');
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

  async search(query: string, limit = 100, sources?: string[], offset = 0, dateRange?: DateRange): Promise<SearchResponse> {
    const database = getDb();

    const hasQuery = query.trim().length > 0;
    const { clauses, params } = mapFilters(sources, dateRange);
    const filtered = clauses.length > 0;

    let results: SearchResponse['results'];
    let facets: SearchResponse['facets'];
    let total: number;

    if (hasQuery) {
      // FTS5 search path - use MATCH for full-text search
      const ftsQuery = toFtsQuery(query);
      const filterClause = filtered ? 'AND ' + clauses.join(' AND ') : '';

      results = database.prepare(`
        SELECT
          ${RESULT_COLUMNS},
          snippet(search_entries, 1, '<mark>', '</mark>', '...', 32) as snippet,
          bm25(search_entries) as rank
        FROM ${filtered ? FTS_JOIN_MAP : 'search_entries'}
        WHERE search_entries MATCH ?
        ${filterClause}
        ORDER BY rank
        LIMIT ? OFFSET ?
      `).all(ftsQuery, ...params, limit, offset) as SearchResponse['results'];

      // Facet counts cover every match, whatever is filtered, so the other
      // sources stay on screen to switch to
      facets = database.prepare(`
        SELECT m.source as source, COUNT(*) as count
        FROM ${FTS_JOIN_MAP}
        WHERE search_entries MATCH ?
        GROUP BY m.source
        ORDER BY count DESC
      `).all(ftsQuery) as SearchResponse['facets'];

      // The total is what paging runs out at, so it does follow the filters
      total = filtered
        ? (database.prepare(`
            SELECT COUNT(*) as count
            FROM ${FTS_JOIN_MAP}
            WHERE search_entries MATCH ?
            ${filterClause}
          `).get(ftsQuery, ...params) as { count: number }).count
        : facets.reduce((sum, f) => sum + f.count, 0);
    } else {
      // No query - return recent entries sorted by timestamp (browsing mode).
      // The map picks the page from its indexes; only those rows are then
      // read from the FTS table.
      const filterClause = filtered ? 'WHERE ' + clauses.join(' AND ') : '';

      results = database.prepare(`
        SELECT
          ${RESULT_COLUMNS},
          substr(search_entries.content, 1, 200) as snippet,
          0 as rank
        FROM (
          SELECT m.rowid as map_rowid, m.ts as map_ts
          FROM search_entry_map m
          ${filterClause}
          ORDER BY m.ts DESC
          LIMIT ? OFFSET ?
        ) page
        CROSS JOIN search_entries ON search_entries.rowid = page.map_rowid
        ORDER BY page.map_ts DESC
      `).all(...params, limit, offset) as SearchResponse['results'];

      facets = database.prepare(`
        SELECT m.source as source, COUNT(*) as count
        FROM search_entry_map m
        ${filterClause}
        GROUP BY m.source
        ORDER BY count DESC
      `).all(...params) as SearchResponse['facets'];

      total = facets.reduce((sum, f) => sum + f.count, 0);
    }

    return { results, facets, total };
  }

  async getStats(): Promise<StatsResponse> {
    const database = getDb();

    // Use the search_entry_map table for efficient counting
    const total = database.prepare('SELECT COUNT(*) as count FROM search_entry_map').get() as { count: number };
    const sources = database.prepare(`
      SELECT source as name, COUNT(*) as count
      FROM search_entry_map
      GROUP BY source
      ORDER BY count DESC
    `).all() as { name: string; count: number }[];

    return { total: total.count, sources };
  }

  async getTimeline(query?: string, sources?: string[]): Promise<TimelineResponse> {
    const hasQuery = !!query?.trim();
    const hasSources = !!sources && sources.length > 0;

    // The whole-archive timeline is asked for on every page load and never
    // changes between index runs
    const version = !hasQuery && !hasSources ? indexVersion() : '';
    if (version && fullTimeline?.version === version) return fullTimeline.data;

    const database = getDb();
    const { clauses, params } = mapFilters(sources);
    const allParams: (string | number)[] = [];
    if (hasQuery) {
      clauses.unshift('search_entries MATCH ?');
      allParams.push(toFtsQuery(query!));
    }
    allParams.push(...params);

    const from = hasQuery ? FTS_JOIN_MAP : 'search_entry_map m';
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    // month is pre-computed by the indexer
    const buckets = database.prepare(`
      SELECT m.month as month, m.source as source, COUNT(*) as count
      FROM ${from}
      ${whereClause}
      GROUP BY m.month, m.source
      ORDER BY m.month ASC
    `).all(...allParams) as { month: string; source: string; count: number }[];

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
      const database = getDb();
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
      let doc = database.prepare(`SELECT ${columns} FROM search_entries WHERE rowid = ?`).get(id) as
        | DocumentResponse
        | undefined;
      if (!doc || doc.id !== id) {
        // An index whose rowids don't line up: find it the slow way
        doc = database.prepare(`SELECT ${columns} FROM search_entries WHERE content_rowid = ?`).get(id) as
          | DocumentResponse
          | undefined;
      }
      if (!doc) return null;
      const metadata = getMetadata(database, id);
      return metadata ? { ...doc, metadata } : doc;
    } catch {
      return null;
    }
  }


  async isAvailable(): Promise<boolean> {
    try {
      const database = getDb();
      database.prepare('SELECT 1').get();
      return true;
    } catch {
      return false;
    }
  }
}
