import type { ChronicleStore } from '../../core/chronicle.js';
import type { RunStats } from '../types.js';
import { atUri, markDeleted, upsertRecords } from './store.js';

/**
 * Jetstream turns the atproto firehose into plain JSON over a WebSocket and
 * filters it server-side, so a stream of just your own commits is a few
 * events an hour. `otso watch atproto` listens to it and applies each create,
 * update and delete to the same tables a sync writes.
 *
 * Jetstream v2 wraps each event as { $type: 'message', payload }, and carries
 * a resumable cursor on it; v1 (jetstream1/2.*.bsky.network) sends the event
 * bare with time_us. Both are read, so OTSO_JETSTREAM_URL can point at either
 * or at a self-hosted instance.
 */

export const JETSTREAM = (process.env.OTSO_JETSTREAM_URL ?? 'wss://jetstream.us-east.bsky.network').replace(/\/+$/, '');

export interface CommitEvent {
  did: string;
  operation: 'create' | 'update' | 'delete';
  collection: string;
  rkey: string;
  cid?: string;
  rev?: string;
  record?: any;
  /** Where to resume from: v2's cursor/seq, or v1's time_us. */
  cursor?: number;
}

/** The subscribe URL for one account's commits, resuming at `cursor` when given. */
export function subscribeUrl(did: string, cursor?: number, base = JETSTREAM): string {
  const v1 = /jetstream\d\./.test(base) || base.endsWith('/subscribe');
  const p = new URLSearchParams();
  if (v1) {
    p.set('wantedDids', did);
  } else {
    p.set('dids', did);
    p.set('kinds', 'commit');
  }
  if (cursor !== undefined) p.set('cursor', String(cursor));
  const path = v1 ? (base.endsWith('/subscribe') ? '' : '/subscribe') : '/xrpc/network.bsky.jetstream.subscribeEvents';
  return `${base}${path}?${p}`;
}

/** A commit event from either Jetstream version, or null for anything else. */
export function parseEvent(msg: any): CommitEvent | null {
  if (msg?.$type === 'message' && msg.payload) {
    const e = msg.payload;
    if (!String(e.$type ?? '').endsWith('#commit')) return null;
    if (!e.did || !e.collection || !e.rkey || !e.operation) return null;
    const cursor = Number(e.cursor ?? e.seq);
    return { did: e.did, operation: e.operation, collection: e.collection, rkey: e.rkey, cid: e.cid, rev: e.rev, record: e.record, cursor: Number.isFinite(cursor) ? cursor : undefined };
  }
  if (msg?.kind === 'commit' && msg.commit) {
    const c = msg.commit;
    if (!msg.did || !c.collection || !c.rkey || !c.operation) return null;
    return { did: msg.did, operation: c.operation, collection: c.collection, rkey: c.rkey, cid: c.cid, rev: c.rev, record: c.record, cursor: Number(msg.time_us) || undefined };
  }
  return null;
}

/**
 * Apply a batch of commit events in order (the last word on each record
 * wins). Returns the uris created or updated, for fetching their blobs.
 */
export function applyEvents(store: ChronicleStore, did: string, events: CommitEvent[], stats: RunStats): string[] {
  const last = new Map<string, CommitEvent>();
  let rev: string | undefined;
  for (const e of events) {
    if (e.did !== did) continue;
    const uri = atUri(e.did, e.collection, e.rkey);
    last.delete(uri); // keep order of the final operation
    last.set(uri, e);
    if (e.rev) rev = e.rev;
  }
  const now = new Date().toISOString();
  const writes = [...last.values()].filter((e) => e.operation !== 'delete' && e.record);
  const deletes = [...last.entries()].filter(([, e]) => e.operation === 'delete').map(([uri]) => uri);
  upsertRecords(
    store,
    writes.map((e) => ({ did: e.did, collection: e.collection, rkey: e.rkey, cid: e.cid, value: e.record })),
    stats,
    now
  );
  const deleted = markDeleted(store, { uris: deletes }, now);
  if (deleted) {
    const t = (stats.deleted ??= { inserted: 0, updated: 0 });
    t.updated += deleted;
  }
  // The next sync compares this with the PDS and skips the download when
  // the stream has already brought everything in.
  if (rev) store.setState('repo_rev', rev);
  return writes.map((e) => atUri(e.did, e.collection, e.rkey));
}
