import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyEvents, parseEvent, subscribeUrl } from '../src/connectors/atproto/jetstream.js';
import { CID, blobRefs, decodeCbor, matchesCid, readRepo } from '../src/connectors/atproto/repo.js';
import { linkKind } from '../src/connectors/atproto/backlinks.js';
import { ChronicleStore } from '../src/core/chronicle.js';
import { authenticate, runSync } from '../src/core/runner.js';
import { runTomlQueries, sandbox } from './helpers.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// ── A tiny DAG-CBOR encoder, so the tests can build a real repo CAR ──────────

const enc = new TextEncoder();
function head(major: number, n: number): number[] {
  if (n < 24) return [(major << 5) | n];
  if (n < 256) return [(major << 5) | 24, n];
  if (n < 65536) return [(major << 5) | 25, n >> 8, n & 255];
  return [(major << 5) | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function cbor(v: unknown): number[] {
  if (v === null) return [0xf6];
  if (v === true) return [0xf5];
  if (v === false) return [0xf4];
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = enc.encode(v);
    return [...head(3, b.length), ...b];
  }
  if (v instanceof CID) return [0xd8, 42, ...cbor(Uint8Array.from([0, ...v.bytes]))];
  if (v instanceof Uint8Array) return [...head(2, v.length), ...v];
  if (Array.isArray(v)) return [...head(4, v.length), ...v.flatMap(cbor)];
  const entries = Object.entries(v as object).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1));
  return [...head(5, entries.length), ...entries.flatMap(([k, x]) => [...cbor(k), ...cbor(x)])];
}
const varint = (n: number) => {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  return [...out, n];
};
const cidOf = (bytes: Uint8Array, codec = 0x71) =>
  new CID(Uint8Array.from([1, codec, 0x12, 0x20, ...createHash('sha256').update(bytes).digest()]));

function buildCar(did: string, rev: string, records: Record<string, unknown>) {
  const blocks: [CID, Uint8Array][] = [];
  const put = (v: unknown) => {
    const b = Uint8Array.from(cbor(v));
    const c = cidOf(b);
    blocks.push([c, b]);
    return c;
  };
  const keys = Object.keys(records).sort();
  // Two-level MST: the first key in a left subtree, the rest in the root, so the walk is exercised.
  const entries = (ks: string[]) => {
    let prev = '';
    return ks.map((k) => {
      let p = 0;
      while (p < prev.length && p < k.length && prev[p] === k[p]) p++;
      prev = k;
      return { k: enc.encode(k.slice(p)), p, t: null, v: put(records[k]) };
    });
  };
  const left = put({ e: entries(keys.slice(0, 1)), l: null });
  const root = put({ e: entries(keys.slice(1)), l: left });
  const commit = put({ did, rev, data: root, prev: null, version: 3, sig: new Uint8Array(64) });
  const header = Uint8Array.from(cbor({ roots: [commit], version: 1 }));
  const parts: number[] = [...varint(header.length), ...header];
  for (const [c, b] of [blocks[blocks.length - 1], ...blocks.slice(0, -1)]) parts.push(...varint(c.bytes.length + b.length), ...c.bytes, ...b);
  return Uint8Array.from(parts);
}

// ── Fixtures: a made-up account, records from several apps ───────────────────

const DID = 'did:plc:testaccount';
const PDS = 'https://pds.example.com';
const FRIEND = 'did:plc:friend';
const IMAGE = enc.encode('pretend jpeg bytes');
const IMAGE_CID = cidOf(IMAGE, 0x55);

const post = (text: string, createdAt: string, extra: Record<string, unknown> = {}) => ({ $type: 'app.bsky.feed.post', text, createdAt, ...extra });
const RECORDS_V1: Record<string, unknown> = {
  'app.bsky.feed.post/3aaa': post('hello from otso', '2026-12-01T10:00:00Z', {
    embed: { $type: 'app.bsky.embed.images', images: [{ alt: 'a red door', image: { $type: 'blob', ref: IMAGE_CID, mimeType: 'image/jpeg', size: IMAGE.length } }] },
  }),
  'app.bsky.feed.post/3bbb': post('second post', '2026-12-02T10:00:00Z'),
  'app.bsky.feed.like/3ccc': { $type: 'app.bsky.feed.like', subject: { uri: `at://${FRIEND}/app.bsky.feed.post/3zzz`, cid: 'bafy' }, createdAt: '2026-12-03T10:00:00Z' },
  'site.standard.document/3ddd': { $type: 'site.standard.document', title: 'A long read', textContent: 'Words about owning your data.', publishedAt: '2026-11-30T09:00:00Z', tags: ['indieweb'] },
};

function mockNetwork(state: { rev: string; car: Uint8Array; blob?: Uint8Array; handleDid?: string; appViewDown?: boolean }) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    calls.push(url.toString());
    const p = url.pathname;
    if (p.endsWith('resolveHandle')) return Response.json({ did: state.handleDid ?? DID });
    if (url.hostname === 'plc.directory' && url.pathname !== `/${DID}`) return Response.json({ id: url.pathname.slice(1), service: [{ id: '#atproto_pds', serviceEndpoint: 'https://other-pds.example.com' }] });
    if (url.hostname === 'plc.directory') return Response.json({ id: DID, alsoKnownAs: ['at://me.example.com'], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] });
    if (p.endsWith('getLatestCommit')) return Response.json({ rev: state.rev, cid: 'bafycommit' });
    if (p.endsWith('getRepo')) return new Response(state.car, { headers: { 'content-type': 'application/vnd.ipld.car' } });
    if (p.endsWith('getBlob')) return new Response(state.blob ?? IMAGE);
    if (p === '/links/all') {
      const target = url.searchParams.get('target')!;
      return Response.json({
        links: target.endsWith('/3aaa')
          ? { 'app.bsky.feed.like': { '.subject.uri': { records: 1 } }, 'app.bsky.feed.post': { '.reply.parent.uri': { records: 1 } } }
          : {},
      });
    }
    if (p.endsWith('getBacklinks')) {
      const source = url.searchParams.get('source');
      const records =
        source === 'app.bsky.feed.like:subject.uri'
          ? [{ did: FRIEND, collection: 'app.bsky.feed.like', rkey: '3lk1' }]
          : [
              { did: FRIEND, collection: 'app.bsky.feed.post', rkey: '3rp1' },
              { did: DID, collection: 'app.bsky.feed.post', rkey: '3self' },
            ];
      return Response.json({ total: records.length, records });
    }
    if (state.appViewDown && (p.endsWith('getPosts') || p.endsWith('getProfiles'))) return new Response('{}', { status: 400 });
    if (p.endsWith('getPosts')) {
      return Response.json({ posts: [{ uri: `at://${FRIEND}/app.bsky.feed.post/3rp1`, author: { handle: 'friend.example.org' }, record: { text: 'lovely door', createdAt: '2026-12-01T11:00:00Z' } }] });
    }
    if (p.endsWith('getProfiles')) return Response.json({ profiles: [{ did: FRIEND, handle: 'friend.example.org' }] });
    return new Response('not mocked', { status: 404 });
  }) as typeof fetch;
  return calls;
}

// ── Tests ────────────────────────────────────────────────────────────────────

test('atproto repo: reads a CAR into its commit and every record, in key order', () => {
  const repo = readRepo(buildCar(DID, '3rev1', RECORDS_V1));
  expect(repo.commit).toMatchObject({ did: DID, rev: '3rev1', version: 3 });
  expect(repo.missing).toBe(0);
  expect(repo.records.map((r) => `${r.collection}/${r.rkey}`)).toEqual(Object.keys(RECORDS_V1).sort());
  const first = repo.records.find((r) => r.rkey === '3aaa')!;
  expect(first.value.embed.images[0].image.ref).toEqual({ $link: IMAGE_CID.toString() });
  expect(blobRefs(first.value)).toEqual([{ cid: IMAGE_CID.toString(), mimeType: 'image/jpeg', size: IMAGE.length }]);
  expect(IMAGE_CID.toString()).toMatch(/^bafkrei/);
  expect(matchesCid(IMAGE_CID.toString(), IMAGE)).toBe(true);
  expect(matchesCid(IMAGE_CID.toString(), enc.encode('other bytes'))).toBe(false);
  // Floats, negatives and bytes decode too.
  expect(decodeCbor(Uint8Array.from([0xfb, 0x3f, 0xf8, 0, 0, 0, 0, 0, 0]))).toBe(1.5);
  expect(decodeCbor(Uint8Array.from(cbor(-500)))).toBe(-500);
});

test('atproto: syncs a whole repo into per-collection tables, blobs and search; skips when the revision is unchanged', async () => {
  const { sources } = sandbox();
  const net = { rev: '3rev1', car: buildCar(DID, '3rev1', RECORDS_V1) };
  const calls = mockNetwork(net);

  expect(await authenticate('atproto', { handle: '@me.example.com' })).toBe('@me.example.com');
  await runSync('atproto');

  const dir = join(sources, 'atproto');
  const db = new Database(join(dir, 'chronicle', 'chronicle.db'), { readonly: true });
  try {
    expect((db.query('SELECT COUNT(*) AS n FROM records').get() as any).n).toBe(4);
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as any[]).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['app.bsky.feed.post', 'app.bsky.feed.like', 'site.standard.document', 'blobs', 'backlinks']));
    const doc = db.query('SELECT * FROM "site.standard.document"').get() as any;
    expect(doc).toMatchObject({ uri: `at://${DID}/site.standard.document/3ddd`, title: 'A long read', tags: '["indieweb"]' });
    const blob = db.query('SELECT * FROM blobs').get() as any;
    expect(blob).toMatchObject({ cid: IMAGE_CID.toString(), mime_type: 'image/jpeg', error: null });
    expect(readFileSync(join(dir, blob.path), 'utf8')).toBe('pretend jpeg bytes');
  } finally {
    db.close();
  }
  expect(existsSync(join(dir, 'repo', 'repo.car'))).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, 'repo', 'identity.json'), 'utf8')).id).toBe(DID);

  const rows = runTomlQueries('atproto', sources);
  expect(rows.map((r: any) => r.title).sort()).toEqual(['A long read', 'hello from otso', 'second post']);
  const hello = rows.find((r: any) => r.title === 'hello from otso');
  expect(hello).toMatchObject({ url: `https://bsky.app/profile/${DID}/post/3aaa`, occurred_at: '2026-12-01T10:00:00Z' });
  expect(hello.content).toContain('a red door');
  expect(rows.find((r: any) => r.title === 'A long read').content).toContain('#indieweb');

  // Same revision: one cheap check, no download, no blob refetch.
  calls.length = 0;
  await runSync('atproto');
  expect(calls.some((c) => c.includes('getRepo'))).toBe(false);
  expect(calls.some((c) => c.includes('getBlob'))).toBe(false);

  // A new revision without the second post: kept, marked deleted, out of search.
  const { 'app.bsky.feed.post/3bbb': _, ...rest } = RECORDS_V1;
  net.rev = '3rev2';
  net.car = buildCar(DID, '3rev2', rest);
  await runSync('atproto');
  const after = new Database(join(dir, 'chronicle', 'chronicle.db'), { readonly: true });
  try {
    expect((after.query(`SELECT deleted_at FROM records WHERE rkey = '3bbb'`).get() as any).deleted_at).toBeTruthy();
    expect((after.query(`SELECT deleted_at FROM "app.bsky.feed.post" WHERE rkey = '3bbb'`).get() as any).deleted_at).toBeTruthy();
  } finally {
    after.close();
  }
  expect(runTomlQueries('atproto', sources).map((r: any) => r.title)).not.toContain('second post');
});

test('atproto: keeps syncing the saved DID when its old handle moves to another account', async () => {
  sandbox();
  const net: Parameters<typeof mockNetwork>[0] = { rev: '3rev1', car: buildCar(DID, '3rev1', RECORDS_V1) };
  const calls = mockNetwork(net);
  await authenticate('atproto', { handle: 'me.example.com' });
  net.handleDid = 'did:plc:someoneelse';
  calls.length = 0;
  await runSync('atproto', { full: true });
  expect(calls.some((c) => c.includes('someoneelse') || c.includes('other-pds'))).toBe(false);
  expect(calls.find((c) => c.includes('getRepo'))).toContain(encodeURIComponent(DID));
});

test('atproto: refuses a blob whose bytes do not match its CID', async () => {
  const { sources } = sandbox();
  mockNetwork({ rev: '3rev1', car: buildCar(DID, '3rev1', RECORDS_V1), blob: enc.encode('tampered') });
  await authenticate('atproto', { handle: 'me.example.com' });
  await runSync('atproto');
  const db = new Database(join(sources, 'atproto', 'chronicle', 'chronicle.db'), { readonly: true });
  try {
    expect(db.query('SELECT path, error FROM blobs').get()).toEqual({ path: null, error: 'bytes do not match the CID' });
  } finally {
    db.close();
  }
});

test('atproto: backlinks from Constellation when turned on, without your own records', async () => {
  const { root, sources } = sandbox();
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'settings.json'), JSON.stringify({ atprotoBacklinks: true }));
  const net: Parameters<typeof mockNetwork>[0] = { rev: '3rev1', car: buildCar(DID, '3rev1', RECORDS_V1) };
  const calls = mockNetwork(net);
  await authenticate('atproto', { handle: 'me.example.com' });
  await runSync('atproto');

  const db = new Database(join(sources, 'atproto', 'chronicle', 'chronicle.db'), { readonly: true });
  try {
    const links = db.query('SELECT kind, did, handle, text FROM backlinks ORDER BY kind').all();
    expect(links).toEqual([
      { kind: 'like', did: FRIEND, handle: 'friend.example.org', text: null },
      { kind: 'reply', did: FRIEND, handle: 'friend.example.org', text: 'lovely door' },
    ]);
  } finally {
    db.close();
  }
  expect(calls.find((c) => c.includes('getBacklinks'))).toContain('source=app.bsky.feed.like%3Asubject.uri');

  // The AppView down on a later check: what was stored stays.
  net.appViewDown = true;
  await runSync('atproto', { full: true });
  const kept = new Database(join(sources, 'atproto', 'chronicle', 'chronicle.db'), { readonly: true });
  try {
    expect(kept.query(`SELECT handle, text FROM backlinks WHERE kind = 'reply'`).get()).toEqual({ handle: 'friend.example.org', text: 'lovely door' });
  } finally {
    kept.close();
  }
  const reply = runTomlQueries('atproto', sources).find((r: any) => r.title === 'lovely door');
  expect(reply).toMatchObject({ url: `https://bsky.app/profile/${FRIEND}/post/3rp1` });
  expect(reply.content).toContain('friend.example.org');

  expect(linkKind('app.bsky.feed.post', '.embed.record.uri')).toBe('quote');
  expect(linkKind('app.bsky.feed.post', '.embed.record.record.uri')).toBe('quote');
  expect(linkKind('app.bsky.feed.repost', '.subject.uri')).toBe('repost');
});

test('atproto jetstream: reads v1 and v2 events and applies creates, updates and deletes', () => {
  const { root } = sandbox();
  const store = ChronicleStore.open(join(root, 'stream.db'));
  try {
    const v2 = (operation: string, rkey: string, record?: unknown, seq = 1) => ({
      $type: 'message',
      payload: { $type: 'network.bsky.jetstream.subscribeEvents#commit', did: DID, seq, cursor: seq, operation, collection: 'app.bsky.feed.post', rkey, rev: `r${seq}`, cid: record ? 'bafyx' : undefined, record },
    });
    const v1 = { did: DID, time_us: 1765000000000000, kind: 'commit', commit: { rev: 'r9', operation: 'create', collection: 'site.standard.document', rkey: 'd1', cid: 'bafyd', record: { title: 'Doc', textContent: 'Body' } } };
    expect(parseEvent({ $type: 'message', payload: { $type: 'network.bsky.jetstream.subscribeEvents#identity', did: DID } })).toBeNull();

    const events = [
      parseEvent(v2('create', 'p1', post('first', '2026-12-10T00:00:00Z'), 1))!,
      parseEvent(v2('create', 'p2', post('to delete', '2026-12-10T00:01:00Z'), 2))!,
      parseEvent(v2('update', 'p1', post('first, edited', '2026-12-10T00:00:00Z'), 3))!,
      parseEvent(v1)!,
      { ...parseEvent(v2('create', 'x', post('someone else', '2026-12-10T00:00:00Z'), 4))!, did: FRIEND },
    ];
    expect(events[0].cursor).toBe(1);
    expect(events[3].cursor).toBe(1765000000000000);
    const uris = applyEvents(store, DID, events, {});
    expect(uris).toEqual([`at://${DID}/app.bsky.feed.post/p2`, `at://${DID}/app.bsky.feed.post/p1`, `at://${DID}/site.standard.document/d1`]);
    applyEvents(store, DID, [parseEvent(v2('delete', 'p2', undefined, 5))!], {});
    // An edit that drops a field clears its column in the collection table.
    applyEvents(store, DID, [parseEvent(v2('update', 'p1', post('first, edited', '2026-12-10T00:00:00Z', { embed: { $type: 'app.bsky.embed.external', external: { uri: 'https://example.com' } } }), 6))!], {});
    applyEvents(store, DID, [parseEvent(v2('update', 'p1', post('first, edited', '2026-12-10T00:00:00Z'), 7))!], {});
    expect(store.db.query(`SELECT embed FROM "app.bsky.feed.post" WHERE rkey = 'p1'`).get()).toEqual({ embed: null });

    const rows = store.db.query('SELECT rkey, text, deleted_at IS NOT NULL AS gone FROM records ORDER BY rkey').all();
    expect(rows).toEqual([
      { rkey: 'd1', text: 'Body', gone: 0 },
      { rkey: 'p1', text: 'first, edited', gone: 0 },
      { rkey: 'p2', text: 'to delete', gone: 1 },
    ]);
    expect(store.getState('repo_rev')).toBe('r7');
  } finally {
    store.close();
  }

  expect(subscribeUrl(DID, 42, 'wss://jetstream.us-east.bsky.network')).toBe(
    `wss://jetstream.us-east.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents?dids=${encodeURIComponent(DID)}&kinds=commit&cursor=42`
  );
  expect(subscribeUrl(DID, undefined, 'wss://jetstream2.us-east.bsky.network')).toBe(
    `wss://jetstream2.us-east.bsky.network/subscribe?wantedDids=${encodeURIComponent(DID)}`
  );
});
