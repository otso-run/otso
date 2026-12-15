import { existsSync, mkdirSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChronicleStore, TableDef } from '../../core/chronicle.js';
import { request } from '../../core/http.js';
import type { RunStats } from '../types.js';
import { addStats } from '../util.js';
import { blobRefs, matchesCid } from './repo.js';

/**
 * How an atproto repo lands in SQLite.
 *
 *   records            every record, any collection: uri, collection, rkey,
 *                      cid, the record as JSON, plus a title and text pulled
 *                      out for search. The indexer reads this one.
 *   "<collection>"     one table per collection NSID (app.bsky.feed.post,
 *                      site.standard.document, …), one column per top-level
 *                      field of its records, objects as JSON. New fields add
 *                      columns as they show up.
 *   blobs              images and video the records point at, downloaded to
 *                      <source>/blobs/ and checked against their CID.
 *
 * A record deleted from the repo keeps its rows with deleted_at set (search
 * leaves it out), so the archive still has it; re-creating it clears that.
 */

export const RECORDS_TABLE: TableDef = {
  name: 'records',
  key: 'uri',
  columns: ['uri', 'did', 'collection', 'rkey', 'cid', 'created_at', 'title', 'text', 'json', 'deleted_at', 'updated_at', 'backlinks_checked_at'],
};

export const BLOBS_TABLE: TableDef = {
  name: 'blobs',
  key: 'cid',
  columns: ['cid', 'mime_type', 'size', 'record_uri', 'path', 'fetched_at', 'error'],
};

const COLLECTION_BASE = ['uri', 'rkey', 'cid', 'deleted_at'];

export interface IncomingRecord {
  did: string;
  collection: string;
  rkey: string;
  cid?: string;
  value: any;
}

export const atUri = (did: string, collection: string, rkey: string) => `at://${did}/${collection}/${rkey}`;

const firstString = (...vs: unknown[]) => vs.find((v): v is string => typeof v === 'string' && v.trim() !== '');

/** A title and searchable text for any record, whatever its lexicon. */
export function describe(value: any): { title: string | null; text: string } {
  const v = value ?? {};
  const body = firstString(v.text, v.textContent, v.content, v.description, v.summary, v.body, v.note, v.comment) ?? '';
  const alts = blobAlts(v);
  const tags = Array.isArray(v.tags) ? v.tags.filter((t: unknown) => typeof t === 'string').map((t: string) => `#${t}`) : [];
  const link = firstString(v.embed?.external?.uri, v.url, v.uri);
  const text = [body, ...alts, ...tags, link ?? ''].filter(Boolean).join('\n').trim();
  const heading = firstString(v.title, v.name, v.displayName, v.embed?.external?.title);
  const title = heading ?? (body ? body.split('\n')[0].slice(0, 120) : null);
  return { title, text };
}

function blobAlts(v: any): string[] {
  const images = v?.embed?.images ?? v?.embed?.media?.images ?? [];
  return Array.isArray(images) ? images.map((i: any) => i?.alt).filter((a: unknown) => typeof a === 'string' && a) : [];
}

/** Column name for a record field in its collection table. */
const columnFor = (key: string) => (COLLECTION_BASE.includes(key) ? `record_${key}` : key);

/** Upsert records into `records` and their collection tables. */
export function upsertRecords(store: ChronicleStore, incoming: IncomingRecord[], stats: RunStats, now = new Date().toISOString()): void {
  if (!incoming.length) return;
  const rows = incoming.map((r) => {
    const { title, text } = describe(r.value);
    return {
      uri: atUri(r.did, r.collection, r.rkey),
      did: r.did,
      collection: r.collection,
      rkey: r.rkey,
      cid: r.cid,
      created_at: firstString(r.value?.createdAt, r.value?.publishedAt, r.value?.indexedAt) ?? null,
      title,
      text,
      json: JSON.stringify(r.value),
      deleted_at: null,
      updated_at: now,
      backlinks_checked_at: undefined as string | undefined,
    };
  });
  // Keep when backlinks were last checked across an update.
  store.ensureTable(RECORDS_TABLE);
  const checked = store.db.prepare('SELECT backlinks_checked_at AS at FROM records WHERE uri = ?');
  for (const row of rows) row.backlinks_checked_at = (checked.get(row.uri) as { at: string | null } | null)?.at ?? undefined;
  addStats(stats, 'records', store.upsert(RECORDS_TABLE, rows));

  const byCollection = new Map<string, IncomingRecord[]>();
  for (const r of incoming) byCollection.set(r.collection, [...(byCollection.get(r.collection) ?? []), r]);
  for (const [collection, recs] of byCollection) {
    const fields = new Set<string>();
    for (const r of recs) for (const k of Object.keys(r.value ?? {})) if (k !== '$type') fields.add(k);
    // Columns from earlier records too, so a field an update dropped is cleared, not left stale.
    const existing = (store.db.query(`PRAGMA table_info(${q(collection)})`).all() as { name: string }[]).map((c) => c.name);
    const def = collectionTable(collection, [...fields]);
    for (const c of existing) if (!def.columns.includes(c)) def.columns.push(c);
    store.upsert(
      def,
      recs.map((r) => {
        const row: Record<string, unknown> = { uri: atUri(r.did, r.collection, r.rkey), rkey: r.rkey, cid: r.cid, deleted_at: null };
        for (const [k, v] of Object.entries(r.value ?? {})) if (k !== '$type') row[columnFor(k)] = v;
        return row;
      })
    );
  }
}

export function collectionTable(collection: string, fields: string[] = []): TableDef {
  return { name: collection, key: 'uri', columns: [...COLLECTION_BASE, ...fields.map(columnFor)] };
}

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

/** Mark records deleted. `uris` null means: every live record not in `keep`. */
export function markDeleted(store: ChronicleStore, opts: { uris?: string[]; keep?: Set<string> }, now = new Date().toISOString()): number {
  store.ensureTable(RECORDS_TABLE);
  let uris = opts.uris ?? [];
  if (opts.keep) {
    const live = store.db.query('SELECT uri FROM records WHERE deleted_at IS NULL').all() as { uri: string }[];
    uris = live.map((r) => r.uri).filter((u) => !opts.keep!.has(u));
  }
  if (!uris.length) return 0;
  const tables = new Set((store.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
  let n = 0;
  const run = store.db.transaction(() => {
    const rec = store.db.prepare('UPDATE records SET deleted_at = ?, updated_at = ? WHERE uri = ? AND deleted_at IS NULL');
    for (const uri of uris) {
      n += rec.run(now, now, uri).changes;
      const collection = uri.split('/')[3];
      if (collection && tables.has(collection)) {
        store.db.prepare(`UPDATE ${q(collection)} SET deleted_at = ? WHERE uri = ? AND deleted_at IS NULL`).run(now, uri);
      }
    }
  });
  run();
  return n;
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'application/pdf': 'pdf',
};

/**
 * Download every blob a live record points at that isn't stored yet, into
 * <sourceDir>/blobs/<cid>.<ext>. A blob whose bytes don't hash to its CID is
 * refused. Failures (taken down, deleted) are noted on the row and retried
 * by `otso sync atproto --full`.
 */
export async function fetchBlobs(
  store: ChronicleStore,
  opts: { did: string; pds: string; sourceDir: string; full: boolean; onlyUris?: string[]; log: (m: string) => void },
  stats: RunStats
): Promise<{ fetched: number; failed: number }> {
  store.ensureTable(BLOBS_TABLE);
  const live = opts.onlyUris
    ? opts.onlyUris.map((u) => store.db.query('SELECT uri, json FROM records WHERE uri = ? AND deleted_at IS NULL').get(u)).filter(Boolean)
    : store.db.query("SELECT uri, json FROM records WHERE deleted_at IS NULL AND json LIKE '%mimeType%'").all();
  const wanted = new Map<string, { cid: string; mimeType?: string; size?: number; uri: string }>();
  for (const r of live as { uri: string; json: string }[]) {
    for (const ref of blobRefs(JSON.parse(r.json))) if (!wanted.has(ref.cid)) wanted.set(ref.cid, { ...ref, uri: r.uri });
  }
  const have = store.db.prepare('SELECT path, fetched_at, error FROM blobs WHERE cid = ?');
  const todo = [...wanted.values()].filter((b) => {
    const row = have.get(b.cid) as { path: string | null; fetched_at: string | null; error: string | null } | null;
    if (row?.fetched_at && row.path && existsSync(join(opts.sourceDir, row.path))) return false;
    return !row?.error || opts.full;
  });
  if (!todo.length) return { fetched: 0, failed: 0 };

  mkdirSync(join(opts.sourceDir, 'blobs'), { recursive: true });
  let fetched = 0;
  let failed = 0;
  const rows: Record<string, unknown>[] = [];
  const queue = [...todo];
  const worker = async () => {
    for (let b = queue.shift(); b; b = queue.shift()) {
      const rel = `blobs/${b.cid}.${EXT[b.mimeType ?? ''] ?? 'bin'}`;
      const base = { cid: b.cid, mime_type: b.mimeType, size: b.size, record_uri: b.uri };
      try {
        const res = await request(`${opts.pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(opts.did)}&cid=${encodeURIComponent(b.cid)}`, {
          headers: { Accept: '*/*' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = new Uint8Array(await res.arrayBuffer());
        if (!matchesCid(b.cid, data)) throw new Error('bytes do not match the CID');
        const dest = join(opts.sourceDir, rel);
        await writeFile(`${dest}.part`, data);
        await rename(`${dest}.part`, dest);
        rows.push({ ...base, size: data.length, path: rel, fetched_at: new Date().toISOString(), error: null });
        fetched++;
      } catch (err: any) {
        rows.push({ ...base, path: null, fetched_at: null, error: String(err?.message ?? err).slice(0, 200) });
        failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  addStats(stats, 'blobs', store.upsert(BLOBS_TABLE, rows));
  if (failed) opts.log(`${failed} blob${failed === 1 ? '' : 's'} could not be downloaded (see the blobs table)`);
  return { fetched, failed };
}
