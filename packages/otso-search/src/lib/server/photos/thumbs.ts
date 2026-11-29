import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { findApplePhoto } from './apple';
import { photoConfig } from './config';
import { buildGoogleIndex, findGooglePhoto, readGooglePhoto, VIDEO } from './google';
import { SIZES, type PhotoSize, type PhotoSource } from '$lib/photos';

const run = promisify(execFile);

export { isPhotoSource, SIZES, type PhotoSize, type PhotoSource } from '$lib/photos';

// Videos bigger than this aren't pulled off the share just for a still
const MAX_VIDEO_BYTES = 400 * 1024 * 1024;

export class PhotoUnavailable extends Error {
  constructor(
    readonly reason: 'not-found' | 'no-access' | 'not-configured' | 'too-big',
    message: string
  ) {
    super(message);
  }
}

// Converting is CPU-heavy and the Mac is often busy: two at a time, and
// one request for the same picture waits on the other instead of redoing it
let running = 0;
const queue: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => queue.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.();
  }
}
const inflight = new Map<string, Promise<string>>();
// Misses are remembered for a while so a page of results doesn't redo them
const misses = new Map<string, { at: number; err: PhotoUnavailable }>();
const MISS_TTL = 5 * 60_000;

/** Renders `input` to a JPEG at `out`, at most `px` on the long edge. */
async function convert(input: string, out: string, px: number, video: boolean) {
  const tmp = `${out}.${process.pid}.tmp.jpg`;
  if (video) {
    await run('ffmpeg', ['-v', 'error', '-y', '-ss', '1', '-i', input, '-frames:v', '1', '-vf', `scale='min(${px},iw)':-2`, '-q:v', '5', tmp], {
      timeout: 60_000
    }).catch(() =>
      // shorter than a second: take the first frame
      run('ffmpeg', ['-v', 'error', '-y', '-i', input, '-frames:v', '1', '-vf', `scale='min(${px},iw)':-2`, '-q:v', '5', tmp], { timeout: 60_000 })
    );
  } else {
    await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '75', '-Z', String(px), input, '--out', tmp], { timeout: 60_000 });
  }
  await rename(tmp, out);
}

function cachePath(cacheDir: string, size: PhotoSize, source: string, id: string) {
  const h = createHash('sha1').update(id).digest('hex');
  return join(cacheDir, 'thumbs', size, source, h.slice(0, 2), `${h.slice(2, 18)}.jpg`);
}

/**
 * A JPEG file for one photo at one size, made on first request and cached.
 * Throws PhotoUnavailable when there is nothing to show.
 */
export async function photoFile(source: PhotoSource, id: string, size: PhotoSize): Promise<string> {
  const key = `${source}\0${id}\0${size}`;
  const miss = misses.get(key);
  if (miss && Date.now() - miss.at < MISS_TTL) throw miss.err;
  let job = inflight.get(key);
  if (!job) {
    job = resolvePhoto(source, id, size).finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  try {
    return await job;
  } catch (err) {
    if (err instanceof PhotoUnavailable && err.reason !== 'no-access') misses.set(key, { at: Date.now(), err });
    throw err;
  }
}

async function resolvePhoto(source: PhotoSource, id: string, size: PhotoSize): Promise<string> {
  const config = await photoConfig();
  const px = SIZES[size];

  if (source === 'apple-photos') {
    let files;
    try {
      files = await findApplePhoto(config.appleLibrary, id);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM') {
        throw new PhotoUnavailable('no-access', 'The search server needs Full Disk Access to read the Photos library.');
      }
      throw err;
    }
    if (!files) throw new PhotoUnavailable('not-found', 'This photo is not in the Photos library on this Mac.');
    // Photos' own renders, as they are: the smallest for a thumbnail, the biggest for the preview
    if (files.renders.length) return size === 'thumb' ? files.renders[0].path : files.renders[files.renders.length - 1].path;
    const out = cachePath(config.cacheDir, size, source, id);
    if (existsSync(out)) return out;
    await mkdir(join(out, '..'), { recursive: true });
    await slot(() => convert(files.original!, out, px, VIDEO.test(files.original!)));
    return out;
  }

  const out = cachePath(config.cacheDir, size, source, id);
  if (existsSync(out)) return out;
  if (!config.googleTakeout.length) {
    throw new PhotoUnavailable('not-configured', 'Set googlePhotosTakeout in settings.json to the folder with your Takeout zips.');
  }
  ensureGoogleIndex(config.googleTakeout, config.cacheDir);
  const found = findGooglePhoto(config.cacheDir, id);
  if (!found) throw new PhotoUnavailable('not-found', 'This photo was not found in the Takeout zips.');
  const video = VIDEO.test(found.entry.name);
  if (video && found.entry.size > MAX_VIDEO_BYTES) throw new PhotoUnavailable('too-big', 'This video is too big to make a still from.');
  await mkdir(join(out, '..'), { recursive: true });
  await slot(async () => {
    // Once the preview exists, a thumbnail comes from it instead of the share
    const large = cachePath(config.cacheDir, 'large', source, id);
    if (size === 'thumb' && existsSync(large)) return convert(large, out, px, false);
    const tmp = join(tmpdir(), `otso-photo-${process.pid}-${createHash('sha1').update(id).digest('hex').slice(0, 12)}${extname(found.entry.name) || '.bin'}`);
    try {
      let bytes: Buffer;
      try {
        bytes = await readGooglePhoto(found);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new PhotoUnavailable('not-found', 'The Takeout zip with this photo is not reachable. Is the share mounted?');
        }
        throw err;
      }
      await writeFile(tmp, bytes);
      await convert(tmp, out, px, video);
    } finally {
      await rm(tmp, { force: true });
    }
  });
  return out;
}

/**
 * Indexes the Takeout zips in the background the first time a Google photo
 * is asked for (and again after the folders change). Only zips not seen
 * before are read, so after the first run this is a quick look at the
 * folder. Photos show up as their zips are indexed.
 */
let indexing: { key: string; job: Promise<unknown> } | null = null;
function ensureGoogleIndex(dirs: string[], cacheDir: string) {
  const key = `${dirs.join('\0')}\0${cacheDir}`;
  if (indexing?.key === key) return;
  const started = Date.now();
  indexing = {
    key,
    job: buildGoogleIndex(dirs, cacheDir, (msg) => console.log(`[photos] ${msg}`))
      .then((s) => {
        if (s.zips) console.log(`[photos] indexed ${s.matched} Google photos from ${s.zips} new zips in ${Math.round((Date.now() - started) / 1000)}s`);
      })
      .catch((err) => console.error('[photos] indexing the Takeout zips failed:', err))
  };
}
