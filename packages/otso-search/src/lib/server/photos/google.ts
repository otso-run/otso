import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { basename, dirname, join } from 'node:path';
import { listZip, readZipEntry, type ZipEntry } from './zip';

/**
 * Finds Google Photos media inside Takeout zips. Takeout puts each photo
 * next to a JSON sidecar, and the importer (otso-cli's takeout/photos.ts)
 * names a photo `gphoto-<hash of its sidecar's url>`. Building the index
 * lists every zip's central directory, reads each sidecar for its url, and
 * pairs it with the media file beside it, so a later lookup is one read of
 * one entry in one zip.
 */

const PHOTOS_DIR = /(^|\/)Google Photos\//;
const SIDECAR = /\.json$/i;
const MEDIA = /\.(jpe?g|heic|heif|png|gif|webp|bmp|tiff?|dng|raw|cr2|nef|arw|mp4|mov|m4v|3gp|avi|mkv|webm|mts)$/i;
export const VIDEO = /\.(mp4|mov|m4v|3gp|avi|mkv|webm|mts)$/i;

export interface GooglePhoto {
  zip: string;
  entry: ZipEntry;
}

/** The importer's source id for a sidecar (see shortHash in otso-cli). */
export function googlePhotoId(meta: { url?: string; title?: string; photoTakenTime?: { timestamp?: string } }): string {
  const key = meta.url ?? `${meta.title}|${meta.photoTakenTime?.timestamp}`;
  return `gphoto-${createHash('sha1').update(String(key ?? '')).digest('hex').slice(0, 16)}`;
}

/**
 * The media file name a sidecar belongs to. Takeout cuts long sidecar names
 * short ("IMG_1.HEIC.supplemental-met.json") and moves a duplicate's number
 * to the end ("IMG_1.HEIC.supplemental-metadata(1).json" is "IMG_1(1).HEIC").
 */
export function sidecarMediaName(sidecar: string): string {
  let s = basename(sidecar).replace(/\.json$/i, '');
  let dup = '';
  const m = /\((\d+)\)$/.exec(s);
  if (m) {
    dup = m[0];
    s = s.slice(0, -dup.length);
  }
  const dot = s.lastIndexOf('.');
  if (dot > 0) {
    const tail = s.slice(dot + 1).toLowerCase();
    if (tail && 'supplemental-metadata'.startsWith(tail)) s = s.slice(0, dot);
  }
  if (!dup) return s;
  const ext = s.lastIndexOf('.');
  return ext > 0 ? `${s.slice(0, ext)}${dup}${s.slice(ext)}` : `${s}${dup}`;
}

function openIndex(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      zip TEXT NOT NULL,
      name TEXT NOT NULL,
      offset INTEGER NOT NULL,
      csize INTEGER NOT NULL,
      size INTEGER NOT NULL,
      method INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS zips (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL);
  `);
  return db;
}

export const indexFile = (cacheDir: string) => join(cacheDir, 'google-photos-index.db');

function takeoutZips(dirs: string[]): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names.sort()) if (/\.zip$/i.test(n) && !n.startsWith('.')) out.push(join(dir, n));
  }
  return out;
}

export interface BuildStats {
  zips: number;
  skipped: number;
  sidecars: number;
  matched: number;
  unmatched: string[];
}

/**
 * Builds or updates the index. Zips already indexed at the same size and
 * mtime are skipped, so rerunning after a new Takeout only reads the new
 * zips. Sidecars and their media can land in different zips, so pairing
 * happens after every new zip has been listed.
 */
export async function buildGoogleIndex(
  dirs: string[],
  cacheDir: string,
  log: (msg: string) => void = () => {}
): Promise<BuildStats> {
  const db = openIndex(indexFile(cacheDir));
  const known = new Map(
    (db.prepare('SELECT path, size, mtime FROM zips').all() as { path: string; size: number; mtime: number }[]).map((z) => [z.path, z])
  );
  const stats: BuildStats = { zips: 0, skipped: 0, sidecars: 0, matched: 0, unmatched: [] };
  // folder -> media name -> location
  const media = new Map<string, Map<string, GooglePhoto>>();
  const sidecars: { zip: string; entry: ZipEntry }[] = [];
  const done: { path: string; size: number; mtime: number }[] = [];

  for (const zip of takeoutZips(dirs)) {
    const st = statSync(zip);
    const prev = known.get(zip);
    if (prev && prev.size === st.size && prev.mtime === Math.floor(st.mtimeMs)) {
      stats.skipped++;
      continue;
    }
    let entries: ZipEntry[];
    try {
      entries = await listZip(zip);
    } catch (err) {
      log(`skipping ${basename(zip)}: ${(err as Error).message}`);
      continue;
    }
    stats.zips++;
    for (const entry of entries) {
      if (!PHOTOS_DIR.test(entry.name) || entry.name.endsWith('/')) continue;
      if (SIDECAR.test(entry.name)) {
        if (!/(^|\/)metadata\.json$/i.test(entry.name)) sidecars.push({ zip, entry });
      } else if (MEDIA.test(entry.name)) {
        const folder = dirname(entry.name);
        let names = media.get(folder);
        if (!names) media.set(folder, (names = new Map()));
        names.set(basename(entry.name), { zip, entry });
      }
    }
    done.push({ path: zip, size: st.size, mtime: Math.floor(st.mtimeMs) });
    if (stats.zips % 20 === 0) log(`listed ${stats.zips} zips`);
  }
  log(`listed ${stats.zips} zips, ${sidecars.length} sidecars`);

  // Read sidecars zip by zip in offset order, with one open file per zip
  sidecars.sort((a, b) => (a.zip === b.zip ? a.entry.offset - b.entry.offset : a.zip < b.zip ? -1 : 1));
  const insert = db.prepare(
    'INSERT OR IGNORE INTO photos (id, zip, name, offset, csize, size, method) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const pending: unknown[][] = [];
  const flush = db.transaction((rows: unknown[][]) => {
    for (const r of rows) insert.run(...r);
  });

  let fh: Awaited<ReturnType<typeof open>> | null = null;
  let fhZip = '';
  try {
    for (const { zip, entry } of sidecars) {
      if (zip !== fhZip) {
        await fh?.close();
        fh = await open(zip, 'r');
        fhZip = zip;
      }
      stats.sidecars++;
      let meta: any;
      try {
        const head = Buffer.alloc(30);
        await fh!.read(head, 0, 30, entry.offset);
        const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        const data = Buffer.alloc(entry.compressedSize);
        await fh!.read(data, 0, entry.compressedSize, start);
        meta = JSON.parse((entry.method === 8 ? inflateRawSync(data) : data).toString('utf8'));
      } catch {
        continue;
      }
      if (!meta || typeof meta.title !== 'string') continue;
      const folder = dirname(entry.name);
      const names = media.get(folder);
      const wanted = sidecarMediaName(entry.name);
      let found = names?.get(wanted) ?? names?.get(meta.title);
      if (!found && names) {
        // A long name cut short: the one media file that starts with it
        const stem = wanted.replace(/\.[^.]*$/, '');
        const hits = [...names.keys()].filter((n) => n.startsWith(stem) && !/-edited\./i.test(n));
        if (hits.length === 1) found = names.get(hits[0]);
      }
      if (!found) {
        if (stats.unmatched.length < 50) stats.unmatched.push(entry.name);
        continue;
      }
      stats.matched++;
      const e = found.entry;
      pending.push([googlePhotoId(meta), found.zip, e.name, e.offset, e.compressedSize, e.size, e.method]);
      if (pending.length >= 2000) flush(pending.splice(0));
      if (stats.sidecars % 10000 === 0) log(`read ${stats.sidecars} of ${sidecars.length} sidecars`);
    }
  } finally {
    await fh?.close();
  }
  flush(pending.splice(0));
  const markZip = db.prepare('INSERT OR REPLACE INTO zips (path, size, mtime) VALUES (?, ?, ?)');
  db.transaction(() => done.forEach((z) => markZip.run(z.path, z.size, z.mtime)))();
  db.close();
  return stats;
}

let reader: { file: string; db: Database.Database } | null = null;

/** Where one Google Photos item sits, or null when it isn't indexed. */
export function findGooglePhoto(cacheDir: string, id: string): GooglePhoto | null {
  const file = indexFile(cacheDir);
  if (!reader || reader.file !== file) {
    try {
      // Not readonly: a read-only connection can't open a WAL database whose
      // -shm file is gone, which is how the index is left after a build
      reader = { file, db: new Database(file, { fileMustExist: true }) };
    } catch {
      return null;
    }
  }
  const row = reader.db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as
    | { zip: string; name: string; offset: number; csize: number; size: number; method: number }
    | undefined;
  if (!row) return null;
  return {
    zip: row.zip,
    entry: { name: row.name, offset: row.offset, compressedSize: row.csize, size: row.size, method: row.method }
  };
}

export const readGooglePhoto = (p: GooglePhoto) => readZipEntry(p.zip, p.entry);
