import { createHash } from 'node:crypto';
import { constants, existsSync, readdirSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { avoidOtherAppsData, containerFolder, fullDiskAccessHint, isOtherAppsData, isScheduledRun } from '../core/macos-access.js';
import { expandHome } from '../core/paths.js';
import type { RunStats } from './types.js';

export function shortHash(...parts: unknown[]): string {
  return createHash('sha1').update(parts.map((p) => String(p ?? '')).join('\u0000')).digest('hex').slice(0, 16);
}

export function addStats(total: RunStats, table: string, s: { inserted: number; updated: number }): void {
  const t = (total[table] ??= { inserted: 0, updated: 0 });
  t.inserted += s.inserted;
  t.updated += s.updated;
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

/** The extension to save a downloaded file under, from its MIME type. */
export const fileExtension = (mimeType: string | null | undefined): string => EXT[mimeType ?? ''] ?? 'bin';

/**
 * Expand ~ and a single "*" segment (Things keeps its db under a
 * ThingsData-XXXXX folder whose suffix differs per Mac).
 */
export function resolveLocalPath(pattern: string): string | null {
  const full = expandHome(pattern);
  // In a scheduled run without Full Disk Access, looking inside another app's
  // container would raise an alert; go by whether the container is there.
  if (avoidOtherAppsData() && isOtherAppsData(full)) {
    const folder = containerFolder(full);
    return folder && !folder.includes('*') && existsSync(folder) ? full : null;
  }
  if (!full.includes('*')) return existsSync(full) ? full : null;
  const parts = full.split('/');
  const i = parts.findIndex((p) => p.includes('*'));
  const parent = parts.slice(0, i).join('/') || '/';
  const re = new RegExp('^' + parts[i].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
  let entries: string[] = [];
  try {
    entries = readdirSync(parent);
  } catch {
    return null;
  }
  for (const e of entries.filter((n) => re.test(n)).sort()) {
    const candidate = [parent, e, ...parts.slice(i + 1)].join('/');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** A local source whose app database isn't on this Mac; `otso sync` skips it. */
export class NotOnThisMacError extends Error {
  constructor(displayName: string) {
    super(`${displayName} isn't on this Mac`);
  }
}

export class PermissionError extends Error {
  constructor(path: string) {
    super(
      `Can't read ${path.replace(/^\/Users\/[^/]+/, '~')}. ` +
        (isScheduledRun()
          ? `${fullDiskAccessHint()} so the scheduled sync can read it.`
          : 'Give your terminal app Full Disk Access in System Settings > Privacy & Security > Full Disk Access, then restart the terminal.')
    );
  }
}

/**
 * Copy a live app database (and its -wal/-shm) to a temp folder and open the
 * copy read-only, so we never lock or modify the app's own file. On APFS the
 * copy is a clone, so even multi-GB libraries copy instantly.
 */
export async function withDatabaseCopy<T>(path: string, fn: (db: Database) => T | Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'otso-local-'));
  const dest = join(dir, basename(path));
  try {
    try {
      await copyFile(path, dest, constants.COPYFILE_FICLONE);
    } catch (err: any) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') throw new PermissionError(path);
      throw err;
    }
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(path + suffix)) {
        await copyFile(path + suffix, dest + suffix, constants.COPYFILE_FICLONE).catch(() => {});
      }
    }
    const db = new Database(dest);
    try {
      return await fn(db);
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function columnsOf(db: Database, table: string): Set<string> {
  return new Set((db.query(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((r) => r.name));
}

export function firstColumn(cols: Set<string>, candidates: string[]): string | null {
  return candidates.find((c) => cols.has(c)) ?? null;
}


const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  ndash: '–', mdash: '—', hellip: '…', middot: '·',
  copy: '©', reg: '®', trade: '™', deg: '°', times: '×',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Plain text from an HTML page or article: drop scripts, styles and tags,
 * keep paragraph breaks, decode entities. Good enough for full-text search;
 * not meant for display.
 */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|template|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>|<\/?(p|div|h[1-6]|li|tr|section|article|blockquote|pre|figure|figcaption|ul|ol|table|header|footer)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n[\s]*/g, '\n')
    .trim();
}
