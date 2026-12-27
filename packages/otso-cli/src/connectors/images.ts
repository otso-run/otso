import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChronicleStore, Row, TableDef } from '../core/chronicle.js';
import { request } from '../core/http.js';
import type { RunContext, RunStats } from './types.js';
import { addStats, fileExtension } from './util.js';

/**
 * Where each downloaded image is, or why it couldn't be had. Not one of a
 * connector's tables: those are counted for `otso status`, which should show
 * posts.
 */
const IMAGES_TABLE: TableDef = {
  name: 'images',
  key: 'id',
  columns: ['id', 'url', 'path', 'size', 'fetched_at', 'error'],
};

export interface WantedImage {
  /** Names the file, so it must stay the same from one sync to the next. */
  id: string;
  url: string;
}

/** Failures in a row, other than missing images, before giving up until the next sync. */
const GIVE_UP_AFTER = 5;

/**
 * Downloads every wanted image that isn't on disk yet to
 * <source>/images/<id>.<ext>. What's on disk is what counts, so a run that is
 * stopped partway doesn't fetch the same images again. An image the service
 * no longer has is noted in the table and tried again only by a full sync;
 * other failures by the next sync.
 */
export async function fetchImages(
  { store, sourceDir, full, log }: Pick<RunContext, 'sourceDir' | 'full' | 'log'> & { store: ChronicleStore },
  wanted: WantedImage[],
  stats: RunStats,
): Promise<void> {
  store.ensureTable(IMAGES_TABLE);
  if (!wanted.length) return;
  const dir = join(sourceDir, 'images');
  mkdirSync(dir, { recursive: true });
  const onDisk = new Map(readdirSync(dir).filter((f) => !f.endsWith('.part')).map((f) => [f.split('.')[0], f]));
  const failedBefore = new Set((store.db.query('SELECT id FROM images WHERE error IS NOT NULL').all() as { id: string }[]).map((r) => r.id));
  // Ids come from the service, so only take ones that are safe as a file name.
  const unique = [...new Map(wanted.map((w) => [w.id, w])).values()].filter((w) => /^[\w-]+$/.test(w.id));

  // Files a stopped run left on disk without getting to record them.
  const recorded = new Set((store.db.query('SELECT id FROM images WHERE path IS NOT NULL').all() as { id: string }[]).map((r) => r.id));
  const unrecorded = unique.flatMap(({ id, url }) => {
    const name = onDisk.get(id);
    if (!name || recorded.has(id)) return [];
    const { size, mtime } = statSync(join(dir, name));
    return [{ id, url, path: `images/${name}`, size, fetched_at: mtime.toISOString() }];
  });
  if (unrecorded.length) addStats(stats, 'images', store.upsert(IMAGES_TABLE, unrecorded));

  const queue = unique.filter((w) => !onDisk.has(w.id) && (full || !failedBefore.has(w.id)));
  if (!queue.length) return;
  const total = queue.length;
  const images = (n: number) => `${n.toLocaleString()} image${n === 1 ? '' : 's'}`;
  log(`Downloading ${images(total)}`);

  const rows: Row[] = [];
  let fetched = 0;
  let gone = 0;
  let failedInARow = 0;
  const worker = async () => {
    while (queue.length && failedInARow < GIVE_UP_AFTER) {
      const { id, url } = queue.shift()!;
      try {
        // Tumblr answers with a web page instead of the image if text/html is accepted.
        const res = await request(url, { headers: { Accept: 'image/*, video/*' }, retries: 2 });
        const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        const error = [403, 404, 410].includes(res.status) ? `HTTP ${res.status}` : res.ok && !/^(image|video)\//.test(type) ? `not an image (${type})` : null;
        if (error) {
          rows.push({ id, url, error });
          gone++;
          continue;
        }
        const data = new Uint8Array(await res.arrayBuffer());
        if (!res.ok || !data.length) throw new Error(`HTTP ${res.status}`);
        const name = `${id}.${fileExtension(type)}`;
        await writeFile(join(dir, `${name}.part`), data);
        await rename(join(dir, `${name}.part`), join(dir, name));
        rows.push({ id, url, path: `images/${name}`, size: data.length, fetched_at: new Date().toISOString() });
        failedInARow = 0;
        if (++fetched % 100 === 0) log(`${fetched.toLocaleString()} of ${images(total)}`);
      } catch {
        failedInARow++;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  addStats(stats, 'images', store.upsert(IMAGES_TABLE, rows));
  const later = total - fetched - gone;
  if (gone) log(`${images(gone)} no longer available (see the images table)`);
  if (later) log(`${images(later)} could not be downloaded; the next sync tries again`);
}
