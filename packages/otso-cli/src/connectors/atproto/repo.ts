import { createHash } from 'node:crypto';

/**
 * Just enough of IPLD to read an atproto repository export, with no
 * dependencies: a DAG-CBOR decoder, CIDs, CAR v1, and the Merkle Search Tree
 * walk that turns the CAR's blocks into `<collection>/<rkey>` → record.
 *
 * A repo CAR (com.atproto.sync.getRepo) is a header naming one root CID,
 * then blocks. The root is the signed commit { did, version, data, rev, … };
 * `data` is the MST root. Each MST node is { l, e: [{ p, k, v, t }] }: `l`
 * is the subtree left of every entry, each entry's key is the first `p`
 * bytes of the previous entry's key plus `k`, `v` is the record's CID and
 * `t` the subtree to the entry's right. An in-order walk yields keys sorted.
 *
 * Records come out in atproto's JSON form: CIDs as { $link }, bytes as
 * { $bytes } (base64, unpadded), the shape the XRPC JSON APIs and Jetstream
 * use, so a record from the CAR and one from the stream store identically.
 */

export class CID {
  constructor(readonly bytes: Uint8Array) {}
  toString(): string {
    return 'b' + base32(this.bytes);
  }
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(s: string): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error(`Not base32: ${ch}`);
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

function readVarint(buf: Uint8Array, pos: number): [number, number] {
  let n = 0;
  let shift = 0;
  for (;;) {
    if (pos >= buf.length) throw new Error('Truncated varint');
    const b = buf[pos++];
    n += (b & 0x7f) * 2 ** shift;
    if (b < 0x80) return [n, pos];
    shift += 7;
  }
}

/** Length in bytes of the binary CID starting at `pos`. */
function cidLength(buf: Uint8Array, pos: number): number {
  if (buf[pos] === 0x12 && buf[pos + 1] === 0x20) return 34; // CIDv0: bare sha2-256 multihash
  let p = pos;
  [, p] = readVarint(buf, p); // version
  [, p] = readVarint(buf, p); // codec
  [, p] = readVarint(buf, p); // multihash code
  let len: number;
  [len, p] = readVarint(buf, p);
  return p + len - pos;
}

/** A CID's parts, for checking downloaded blob bytes against it. */
export function parseCid(cid: string): { codec: number; hashCode: number; digest: Uint8Array } | null {
  if (!cid.startsWith('b')) return null;
  try {
    const bytes = fromBase32(cid.slice(1));
    let p = 0;
    let version: number, codec: number, hashCode: number, len: number;
    [version, p] = readVarint(bytes, p);
    if (version !== 1) return null;
    [codec, p] = readVarint(bytes, p);
    [hashCode, p] = readVarint(bytes, p);
    [len, p] = readVarint(bytes, p);
    return { codec, hashCode, digest: bytes.slice(p, p + len) };
  } catch {
    return null;
  }
}

/** True when `data` hashes to `cid` (sha2-256 only; other hashes aren't checked and pass). */
export function matchesCid(cid: string, data: Uint8Array): boolean {
  const parsed = parseCid(cid);
  if (!parsed || parsed.hashCode !== 0x12) return true;
  const digest = createHash('sha256').update(data).digest();
  return Buffer.compare(digest, Buffer.from(parsed.digest)) === 0;
}

const utf8 = new TextDecoder();

/** Decode one DAG-CBOR value. Maps become plain objects; tag 42 becomes a CID. */
export function decodeCbor(buf: Uint8Array): unknown {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;

  const length = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return buf[pos++];
    if (info === 25) {
      const v = view.getUint16(pos);
      pos += 2;
      return v;
    }
    if (info === 26) {
      const v = view.getUint32(pos);
      pos += 4;
      return v;
    }
    if (info === 27) {
      const v = view.getBigUint64(pos);
      pos += 8;
      return Number(v);
    }
    throw new Error(`Unsupported CBOR length ${info}`);
  };

  const item = (): unknown => {
    if (pos >= buf.length) throw new Error('Truncated CBOR');
    const head = buf[pos++];
    const major = head >> 5;
    const info = head & 31;
    switch (major) {
      case 0:
        return length(info);
      case 1:
        return -1 - length(info);
      case 2: {
        const n = length(info);
        const out = buf.slice(pos, pos + n);
        pos += n;
        return out;
      }
      case 3: {
        const n = length(info);
        const out = utf8.decode(buf.subarray(pos, pos + n));
        pos += n;
        return out;
      }
      case 4: {
        const n = length(info);
        const out = new Array(n);
        for (let i = 0; i < n; i++) out[i] = item();
        return out;
      }
      case 5: {
        const n = length(info);
        const out: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) {
          const k = item();
          out[String(k)] = item();
        }
        return out;
      }
      case 6: {
        const tag = length(info);
        const inner = item();
        if (tag === 42 && inner instanceof Uint8Array) return new CID(inner.subarray(1)); // drop the 0x00 multibase prefix
        return inner;
      }
      case 7: {
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22 || info === 23) return null;
        if (info === 25) {
          const half = view.getUint16(pos);
          pos += 2;
          const exp = (half >> 10) & 31;
          const frac = half & 1023;
          const sign = half & 0x8000 ? -1 : 1;
          if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
          if (exp === 31) return frac ? NaN : sign * Infinity;
          return sign * 2 ** (exp - 15) * (1 + frac / 1024);
        }
        if (info === 26) {
          const v = view.getFloat32(pos);
          pos += 4;
          return v;
        }
        if (info === 27) {
          const v = view.getFloat64(pos);
          pos += 8;
          return v;
        }
        throw new Error(`Unsupported CBOR simple value ${info}`);
      }
    }
    throw new Error('Unreachable');
  };

  return item();
}

/** A decoded value in atproto's JSON form ($link, $bytes). */
export function toJson(v: unknown): any {
  if (v instanceof CID) return { $link: v.toString() };
  if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString('base64').replace(/=+$/, '') };
  if (Array.isArray(v)) return v.map(toJson);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = toJson(x);
    return out;
  }
  return v;
}

export interface Car {
  roots: string[];
  blocks: Map<string, Uint8Array>;
}

/** Read a CAR v1 file into its root CIDs and a CID → block map. */
export function readCar(buf: Uint8Array): Car {
  let [headerLen, pos] = readVarint(buf, 0);
  const header = decodeCbor(buf.subarray(pos, pos + headerLen)) as { version?: number; roots?: unknown[] };
  if (header?.version !== 1) throw new Error(`Not a CAR v1 file (version ${header?.version})`);
  pos += headerLen;
  const roots = (header.roots ?? []).map((r) => String(r));
  const blocks = new Map<string, Uint8Array>();
  while (pos < buf.length) {
    let len: number;
    [len, pos] = readVarint(buf, pos);
    const end = pos + len;
    const cl = cidLength(buf, pos);
    blocks.set(new CID(buf.slice(pos, pos + cl)).toString(), buf.subarray(pos + cl, end));
    pos = end;
  }
  return { roots, blocks };
}

export interface Commit {
  did: string;
  version: number;
  rev: string;
  data: string;
  cid: string;
}

export interface RepoRecord {
  collection: string;
  rkey: string;
  cid: string;
  value: any;
}

export interface Repo {
  commit: Commit;
  records: RepoRecord[];
  /** Record CIDs the CAR named but didn't include (a partial export). */
  missing: number;
}

/** Parse a repo CAR: its commit and every record, in key order. */
export function readRepo(buf: Uint8Array): Repo {
  const car = readCar(buf);
  const root = car.roots[0];
  const rootBlock = root && car.blocks.get(root);
  if (!rootBlock) throw new Error('The CAR has no commit block');
  const c = decodeCbor(rootBlock) as any;
  if (typeof c?.did !== 'string' || !(c.data instanceof CID)) throw new Error('The CAR root is not a repo commit');
  const commit: Commit = { did: c.did, version: c.version, rev: c.rev, data: c.data.toString(), cid: root };

  const records: RepoRecord[] = [];
  let missing = 0;
  const seen = new Set<string>();
  const walk = (cid: string) => {
    if (seen.has(cid)) return;
    seen.add(cid);
    const block = car.blocks.get(cid);
    if (!block) {
      missing++;
      return;
    }
    const node = decodeCbor(block) as { l?: CID | null; e?: { p: number; k: Uint8Array; v: CID; t?: CID | null }[] };
    if (node.l) walk(node.l.toString());
    let last = new Uint8Array();
    for (const e of node.e ?? []) {
      const key = new Uint8Array(e.p + e.k.length);
      key.set(last.subarray(0, e.p));
      key.set(e.k, e.p);
      last = key;
      const path = utf8.decode(key);
      const slash = path.indexOf('/');
      const recordCid = e.v.toString();
      const recBlock = car.blocks.get(recordCid);
      if (!recBlock) missing++;
      else records.push({ collection: path.slice(0, slash), rkey: path.slice(slash + 1), cid: recordCid, value: toJson(decodeCbor(recBlock)) });
      if (e.t) walk(e.t.toString());
    }
  };
  walk(commit.data);
  return { commit, records, missing };
}

export interface BlobRef {
  cid: string;
  mimeType?: string;
  size?: number;
}

/** Every blob a record points at: { $type: 'blob', ref: { $link } }, or the legacy { cid, mimeType }. */
export function blobRefs(value: unknown, out: BlobRef[] = []): BlobRef[] {
  if (Array.isArray(value)) {
    for (const v of value) blobRefs(v, out);
  } else if (value && typeof value === 'object') {
    const o = value as Record<string, any>;
    if (o.$type === 'blob' && typeof o.ref?.$link === 'string') {
      out.push({ cid: o.ref.$link, mimeType: o.mimeType, size: o.size });
      return out;
    }
    if (typeof o.cid === 'string' && typeof o.mimeType === 'string' && Object.keys(o).length === 2) {
      out.push({ cid: o.cid, mimeType: o.mimeType });
      return out;
    }
    for (const v of Object.values(o)) blobRefs(v, out);
  }
  return out;
}
