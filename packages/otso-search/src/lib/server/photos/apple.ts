import Database from 'better-sqlite3';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Finds the JPEGs Photos already made for an asset. A Photos library keeps
 * small renders of every photo and video under resources/derivatives, named
 * <UUID>_<kind>.jpeg in a folder per first letter of the UUID, and the
 * original under originals/. The renders are used as they are, so nothing
 * has to be copied or converted for most assets.
 */

export interface AppleFiles {
  /** Rendered JPEGs, smallest first. */
  renders: { path: string; size: number }[];
  original: string | null;
}

const LISTING_TTL = 10 * 60_000;
const listings = new Map<string, { at: number; byUuid: Map<string, string[]> }>();

/** Files in one folder grouped by the UUID their names start with. */
async function listing(dir: string): Promise<Map<string, string[]>> {
  const hit = listings.get(dir);
  if (hit && Date.now() - hit.at < LISTING_TTL) return hit.byUuid;
  const byUuid = new Map<string, string[]>();
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch (err) {
    // EPERM (or EACCES) without Full Disk Access; ENOENT for a letter with no assets
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') throw Object.assign(err as Error, { code: 'EPERM' });
    if (code !== 'ENOENT') console.warn(`[photos] can't list ${dir}: ${code}`);
  }
  for (const n of names) {
    const uuid = n.slice(0, 36).toUpperCase();
    let list = byUuid.get(uuid);
    if (!list) byUuid.set(uuid, (list = []));
    list.push(n);
  }
  listings.set(dir, { at: Date.now(), byUuid });
  return byUuid;
}

const UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

/**
 * The importer keys Apple Photos records on the iCloud asset id
 * (ZCLOUDASSETGUID), which is the same on every device, while the files in
 * a library are named by that library's own ZUUID. This maps one to the
 * other from the library's database, read again every few minutes.
 */
let cloudMap: { library: string; at: number; byCloud: Map<string, string> } | null = null;
function localUuid(library: string, id: string): string {
  if (!cloudMap || cloudMap.library !== library || Date.now() - cloudMap.at > LISTING_TTL) {
    const byCloud = new Map<string, string>();
    try {
      const db = new Database(join(library, 'database', 'Photos.sqlite'), { readonly: true, fileMustExist: true });
      try {
        const rows = db
          .prepare('SELECT ZUUID AS uuid, ZCLOUDASSETGUID AS cloud FROM ZASSET WHERE ZCLOUDASSETGUID IS NOT NULL')
          .all() as { uuid: string; cloud: string }[];
        for (const r of rows) byCloud.set(r.cloud.toUpperCase(), r.uuid.toUpperCase());
      } finally {
        db.close();
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') throw Object.assign(err as Error, { code: 'EPERM' });
      console.warn(`[photos] can't read the Photos database: ${(err as Error).message}`);
    }
    cloudMap = { library, at: Date.now(), byCloud };
  }
  return cloudMap.byCloud.get(id) ?? id;
}

export async function findApplePhoto(library: string, uuid: string): Promise<AppleFiles | null> {
  if (!UUID.test(uuid)) return null;
  const id = localUuid(library, uuid.toUpperCase());
  const letter = id[0];
  const dirs = [join(library, 'resources', 'derivatives', letter), join(library, 'resources', 'derivatives', 'masters', letter)];
  const renders: AppleFiles['renders'] = [];
  for (const dir of dirs) {
    for (const name of (await listing(dir)).get(id) ?? []) {
      if (!/\.jpe?g$/i.test(name)) continue;
      const path = join(dir, name);
      try {
        renders.push({ path, size: (await stat(path)).size });
      } catch {
        // gone since the listing
      }
    }
  }
  renders.sort((a, b) => a.size - b.size);
  const originals = join(library, 'originals', letter);
  const orig = (await listing(originals)).get(id)?.find((n) => !n.endsWith('.aae'));
  const original = orig ? join(originals, orig) : null;
  if (!renders.length && !original) {
    await explainMiss(library, [...dirs, originals]);
    return null;
  }
  return { renders, original };
}

let explainedAt = 0;
/**
 * Says once in a while what the library looked like when a photo wasn't
 * found (which folders exist and how many files they hold), so a library
 * laid out differently shows up in the server log instead of as missing
 * pictures. File names stay out of the log.
 */
async function explainMiss(library: string, dirs: string[]) {
  if (Date.now() - explainedAt < LISTING_TTL) return;
  explainedAt = Date.now();
  const parts: string[] = [];
  for (const dir of [library, join(library, 'resources'), join(library, 'resources', 'derivatives'), ...dirs]) {
    try {
      const names = await readdir(dir);
      // One name shows how files are named (a UUID and a suffix), nothing personal
      const sample = names.find((n) => /^[0-9A-F-]{36}/i.test(n));
      parts.push(`${dir.slice(library.length) || '/'}: ${names.length}${sample ? ` (e.g. ${sample})` : ''}`);
    } catch (err) {
      parts.push(`${dir.slice(library.length) || '/'}: ${(err as NodeJS.ErrnoException).code}`);
    }
  }
  console.warn(`[photos] Apple Photos asset ${dirs[0].slice(-1)}… wasn't found; library ${parts.join(', ')}`);
}
