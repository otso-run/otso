import Database from 'better-sqlite3';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import path from 'path';

// Path to Otso's FTS5 search database
// In dev: cwd is packages/otso-search, so ../../data/otso/search.db
// In production: adjust as needed
export const DB_PATH = process.env.OTSO_DATA_DIR
  ? path.join(process.env.OTSO_DATA_DIR, 'otso', 'search.db')
  : path.join(process.cwd(), '../../data/otso/search.db');

/**
 * How a statement's rows come back: every row as an object, the first row as
 * an object (or undefined), or every row as an array of column values.
 */
export type QueryMode = 'all' | 'get' | 'raw';
export type QueryParams = (string | number)[];

// better-sqlite3 is synchronous: while a statement runs, the thread it runs on
// does nothing else. On the server's own thread that means one slow search
// holds up every other request, including the next keystroke's. So statements
// run on a few worker threads, each with its own read-only connection, and a
// request that needs several (results, counts, timeline) runs them side by
// side.
//
// The worker is kept as source text and started with `eval`, so it loads the
// same way under `vite dev`, a production build and the tests, with no second
// file for the bundler to find.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const Database = require(workerData.sqlite);
const db = new Database(workerData.dbPath, { readonly: true });
for (const pragma of workerData.pragmas) db.pragma(pragma);
const statements = new Map();
parentPort.on('message', ({ id, sql, params, mode }) => {
  try {
    const key = mode + ':' + sql;
    let stmt = statements.get(key);
    if (!stmt) {
      if (statements.size >= 200) statements.clear();
      stmt = db.prepare(sql);
      if (mode === 'raw') stmt.raw(true);
      statements.set(key, stmt);
    }
    const rows = mode === 'get' ? stmt.get(...params) : stmt.all(...params);
    parentPort.postMessage({ id, rows });
  } catch (err) {
    parentPort.postMessage({ id, error: String((err && err.message) || err) });
  }
});
`;

function pragmas(): string[] {
  const list = ['mmap_size = 268435456', 'cache_size = -32000'];
  if (process.env.OTSO_SQLITE_JOURNAL !== 'delete') list.unshift('journal_mode = WAL');
  return list;
}

// Enough to run one request's statements side by side with room for a second
// request, without opening a connection per core
const POOL_SIZE = Math.max(1, Math.min(4, Number(process.env.OTSO_SEARCH_WORKERS ?? 4) || 0));

interface Job {
  sql: string;
  params: QueryParams;
  mode: QueryMode;
  resolve: (rows: unknown) => void;
  reject: (err: Error) => void;
}

interface PoolWorker {
  worker: Worker;
  job: Job | null;
}

interface Pool {
  source: string;
  dbPath: string;
  workers: PoolWorker[];
  queue: Job[];
  /** Set once a worker can't be started: statements then run on this thread */
  broken: boolean;
  nextId: number;
}

// Kept on globalThis so a dev-server module reload reuses the running workers
// instead of starting another set each time a file is saved
const POOL_KEY = Symbol.for('otso.search.pool');
const store = globalThis as unknown as Record<symbol, Pool | undefined>;

function getPool(): Pool {
  let pool = store[POOL_KEY];
  if (pool && (pool.source !== WORKER_SOURCE || pool.dbPath !== DB_PATH)) {
    for (const w of pool.workers) void w.worker.terminate();
    pool = undefined;
  }
  if (!pool) {
    pool = { source: WORKER_SOURCE, dbPath: DB_PATH, workers: [], queue: [], broken: false, nextId: 1 };
    store[POOL_KEY] = pool;
  }
  return pool;
}

function sqlitePath(): string {
  try {
    return createRequire(import.meta.url).resolve('better-sqlite3');
  } catch {
    return createRequire(path.join(process.cwd(), 'package.json')).resolve('better-sqlite3');
  }
}

function startWorker(pool: Pool): PoolWorker | null {
  try {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { sqlite: sqlitePath(), dbPath: DB_PATH, pragmas: pragmas() }
    });
    const entry: PoolWorker = { worker, job: null };

    worker.on('message', (msg: { id: number; rows?: unknown; error?: string }) => {
      const job = entry.job;
      entry.job = null;
      if (job) {
        if (msg.error !== undefined) job.reject(new Error(msg.error));
        else job.resolve(msg.rows);
      }
      dispatch(pool);
    });

    // A worker that dies (the database can't be opened, say) fails the
    // statement it was running and is dropped; the next statement starts a
    // fresh one, or falls back to this thread if that can't be done either.
    const drop = (err: Error) => {
      const i = pool.workers.indexOf(entry);
      if (i === -1) return;
      pool.workers.splice(i, 1);
      const job = entry.job;
      entry.job = null;
      job?.reject(err);
      dispatch(pool);
    };
    worker.on('error', (err) => drop(err instanceof Error ? err : new Error(String(err))));
    worker.on('exit', () => drop(new Error('The search worker stopped.')));
    // Idle workers shouldn't keep a finished script or test run alive
    worker.unref();

    pool.workers.push(entry);
    return entry;
  } catch (err) {
    console.error('[search] could not start a worker thread; running queries inline', err);
    pool.broken = true;
    return null;
  }
}

function dispatch(pool: Pool): void {
  while (pool.queue.length > 0) {
    if (pool.broken) {
      const job = pool.queue.shift()!;
      try {
        job.resolve(runInline(job.sql, job.params, job.mode));
      } catch (err) {
        job.reject(err instanceof Error ? err : new Error(String(err)));
      }
      continue;
    }
    let free = pool.workers.find((w) => w.job === null);
    if (!free && pool.workers.length < POOL_SIZE) free = startWorker(pool) ?? undefined;
    if (!free) {
      if (pool.broken) continue;
      return;
    }
    const job = pool.queue.shift()!;
    free.job = job;
    free.worker.postMessage({ id: pool.nextId++, sql: job.sql, params: job.params, mode: job.mode });
  }
}

let inlineDb: Database.Database | null = null;

/** A connection on the calling thread, for when worker threads can't be used. */
function runInline(sql: string, params: QueryParams, mode: QueryMode): unknown {
  if (!inlineDb) {
    inlineDb = new Database(DB_PATH, { readonly: true });
    for (const pragma of pragmas()) inlineDb.pragma(pragma);
  }
  const stmt = inlineDb.prepare(sql);
  if (mode === 'raw') stmt.raw(true);
  return mode === 'get' ? stmt.get(...params) : stmt.all(...params);
}

/**
 * Run one read-only statement against the search index, off the server's
 * thread. Start several without awaiting in between to run them side by side.
 */
export function query<T>(sql: string, params: QueryParams = [], mode: QueryMode = 'all'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const pool = getPool();
    pool.queue.push({ sql, params, mode, resolve: resolve as (rows: unknown) => void, reject });
    dispatch(pool);
  });
}
