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
    // EPERM without Full Disk Access; ENOENT for a letter with no assets
    if ((err as NodeJS.ErrnoException).code === 'EPERM') throw err;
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

export async function findApplePhoto(library: string, uuid: string): Promise<AppleFiles | null> {
  if (!UUID.test(uuid)) return null;
  const id = uuid.toUpperCase();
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
  if (!renders.length && !original) return null;
  return { renders, original };
}
