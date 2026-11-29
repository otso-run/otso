import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/**
 * Where the photo files are, read from ~/.otso/config/settings.json:
 *
 *   "applePhotosLibrary": "~/Pictures/Photos Library.photoslibrary",
 *   "googlePhotosTakeout": ["/Volumes/Share/takeout-2026"]
 *
 * applePhotosLibrary defaults to the system library. googlePhotosTakeout is
 * one or more folders holding Google Takeout zips, as Google sends them; the
 * zips are read in place and never unpacked. Thumbnails are cached under
 * <data-dir>/photos.
 */

const home = () => process.env.HOME || homedir();
const expand = (p: string) => (p === '~' ? home() : p.startsWith('~/') ? join(home(), p.slice(2)) : p);
const abs = (p: string) => (isAbsolute(expand(p)) ? expand(p) : resolve(expand(p)));

export interface PhotoConfig {
  appleLibrary: string;
  googleTakeout: string[];
  cacheDir: string;
}

let cached: { at: number; value: PhotoConfig } | null = null;

export async function photoConfig(): Promise<PhotoConfig> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const configDir = process.env.OTSO_CONFIG_DIR || join(home(), '.otso', 'config');
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8')) ?? {};
  } catch {
    // no settings file: defaults
  }
  const dataDir = process.env.OTSO_DATA_DIR
    ? abs(process.env.OTSO_DATA_DIR)
    : typeof settings.dataDir === 'string'
      ? abs(settings.dataDir)
      : join(home(), '.otso', 'data');
  const takeout = settings.googlePhotosTakeout;
  const value: PhotoConfig = {
    appleLibrary: abs(
      process.env.OTSO_APPLE_PHOTOS_LIBRARY ||
        (typeof settings.applePhotosLibrary === 'string' ? settings.applePhotosLibrary : '~/Pictures/Photos Library.photoslibrary')
    ),
    googleTakeout: process.env.OTSO_GOOGLE_PHOTOS_TAKEOUT
      ? process.env.OTSO_GOOGLE_PHOTOS_TAKEOUT.split(':').filter(Boolean).map(abs)
      : (Array.isArray(takeout) ? takeout : typeof takeout === 'string' ? [takeout] : [])
          .filter((p): p is string => typeof p === 'string')
          .map(abs),
    cacheDir: join(dataDir, 'photos')
  };
  cached = { at: Date.now(), value };
  return value;
}
