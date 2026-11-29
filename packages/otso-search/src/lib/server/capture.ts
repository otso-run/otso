import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'fs';
import { mkdir, rename, writeFile } from 'fs/promises';
import { hostname } from 'os';
import { dirname, join } from 'path';
import { sourcesDir } from './archived';
import { ApiError } from './v1/http';

/**
 * The capture source: what the Otso apps save into your archive without
 * publishing it. Captures are rows in <sources-dir>/capture/chronicle/chronicle.db,
 * in the same `events` table the other sources use (see
 * packages/otso-cli/src/core/chronicle.ts), read by the `capture` block in
 * data/config/sources.toml. Contract: specs/protocols/otso-api-v1.md.
 */

export const CAPTURE_SOURCE = 'capture';

const EVENT_COLUMNS = [
  'agent', 'end_time', 'object', 'source', 'source_id', 'type', 'result', 'startTime',
  'name', 'description', 'text', 'date_created', 'dateCreated', 'contentLocation',
  'additionalType', 'actionStatus', 'endTime'
];

export interface CaptureInput {
  id?: unknown;
  text?: unknown;
  url?: unknown;
  title?: unknown;
  date?: unknown;
}

export type MediaKind = 'photo' | 'audio';

export interface Capture {
  id: string;
  source: string;
  type: 'bookmark' | 'note' | 'photo' | 'voice-note';
  title: string | null;
  text: string | null;
  url: string | null;
  date: string;
  /** A photo or voice note sent with the capture; fetch it from `url` (relative to the server). */
  media: { kind: MediaKind; contentType: string; size: number; url: string } | null;
}

/** A file sent with a capture, checked by mediaFromFile. */
export interface CaptureMedia {
  kind: MediaKind;
  contentType: string;
  ext: string;
  bytes: Uint8Array;
}

const MEDIA_TYPES: Record<string, { kind: MediaKind; ext: string }> = {
  'image/jpeg': { kind: 'photo', ext: 'jpg' },
  'image/png': { kind: 'photo', ext: 'png' },
  'image/heic': { kind: 'photo', ext: 'heic' },
  'image/webp': { kind: 'photo', ext: 'webp' },
  'audio/mp4': { kind: 'audio', ext: 'm4a' },
  'audio/m4a': { kind: 'audio', ext: 'm4a' },
  'audio/x-m4a': { kind: 'audio', ext: 'm4a' },
  'audio/aac': { kind: 'audio', ext: 'aac' },
  'audio/mpeg': { kind: 'audio', ext: 'mp3' },
  'audio/webm': { kind: 'audio', ext: 'webm' },
  'audio/ogg': { kind: 'audio', ext: 'ogg' },
  'audio/wav': { kind: 'audio', ext: 'wav' }
};
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;

/** Checks an uploaded file: a photo or an audio recording, up to 50 MB. */
export async function mediaFromFile(file: File): Promise<CaptureMedia> {
  const contentType = (file.type || '').split(';')[0].trim().toLowerCase();
  const known = MEDIA_TYPES[contentType];
  if (!known) throw new ApiError(415, 'unsupported_media', 'Send a JPEG, PNG, HEIC or WebP photo, or an M4A, AAC, MP3, WebM, Ogg or WAV recording.');
  if (file.size > MAX_MEDIA_BYTES) throw new ApiError(413, 'too_large', 'Photos and recordings can be up to 50 MB.');
  if (file.size === 0) throw new ApiError(400, 'bad_request', 'The file is empty.');
  return { ...known, contentType, bytes: new Uint8Array(await file.arrayBuffer()) };
}

const mediaUrl = (id: string) => `/api/v1/capture/${id}/media`;

const optionalString = (v: unknown, name: string, max: number): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new ApiError(400, 'bad_request', `${name} must be text.`);
  const s = v.trim();
  if (s.length > max) throw new ApiError(400, 'bad_request', `${name} is longer than ${max} characters.`);
  return s || null;
};

/** Checks a request body and fills in the id and date. */
export function parseCapture(body: CaptureInput | null, media?: CaptureMedia): Capture {
  if (!body || typeof body !== 'object') throw new ApiError(400, 'bad_request', 'Send a JSON object with text or url.');
  const text = optionalString(body.text, 'text', 100_000);
  const title = optionalString(body.title, 'title', 500);
  const rawUrl = optionalString(body.url, 'url', 4096);
  let url: string | null = null;
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('scheme');
      url = u.toString();
    } catch {
      throw new ApiError(400, 'bad_request', 'url must be an http or https address.');
    }
  }
  if (!text && !url && !media) throw new ApiError(400, 'bad_request', 'A capture needs text, a url, or a photo or recording.');

  let id: string;
  if (body.id === undefined || body.id === null) id = randomUUID();
  else if (typeof body.id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.id)) id = body.id.toLowerCase();
  else throw new ApiError(400, 'bad_request', 'id must be 8 to 64 letters, digits or dashes, such as a UUID.');

  let date = new Date();
  if (body.date !== undefined && body.date !== null) {
    const d = typeof body.date === 'string' ? new Date(body.date) : new Date(NaN);
    if (Number.isNaN(d.getTime())) throw new ApiError(400, 'bad_request', 'date must be an ISO 8601 date-time.');
    date = d;
  }
  const type = media ? (media.kind === 'photo' ? 'photo' : 'voice-note') : url ? 'bookmark' : 'note';
  return {
    id,
    source: CAPTURE_SOURCE,
    type,
    title,
    text,
    url,
    date: date.toISOString(),
    media: media ? { kind: media.kind, contentType: media.contentType, size: media.bytes.length, url: mediaUrl(id) } : null
  };
}

export const captureDbPath = async () => join(await sourcesDir(), CAPTURE_SOURCE, 'chronicle', 'chronicle.db');

function open(path: string): Database.Database {
  const db = new Database(path);
  // A rollback journal works on a network share too, and captures are small.
  db.pragma('journal_mode = DELETE');
  db.pragma('busy_timeout = 5000');
  db.exec(`CREATE TABLE IF NOT EXISTS events (${EVENT_COLUMNS.map((c) => `"${c}" TEXT`).join(', ')})`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS "otso_events_source_id_key" ON events ("source_id")');
  return db;
}

function rowToCapture(row: Record<string, string | null>): Capture {
  const object = JSON.parse(row.object ?? '{}');
  const id = String(row.source_id).replace(/^capture:/, '');
  const kind = row.additionalType === 'photo' || row.additionalType === 'audio' ? (row.additionalType as MediaKind) : null;
  return {
    id,
    source: CAPTURE_SOURCE,
    type: kind === 'photo' ? 'photo' : kind === 'audio' ? 'voice-note' : row.type === 'BookmarkAction' ? 'bookmark' : 'note',
    title: object.name ?? null,
    text: row.text ?? null,
    url: object.url ?? null,
    date: row.end_time ?? '',
    media: kind ? { kind, contentType: object.encodingFormat ?? '', size: Number(object.contentSize) || 0, url: mediaUrl(id) } : null
  };
}

/** The file saved with a capture, for GET /api/v1/capture/{id}/media. */
export async function captureMedia(id: string): Promise<{ path: string; contentType: string } | null> {
  if (!/^[a-z0-9-]{8,64}$/.test(id)) return null;
  const path = await captureDbPath();
  if (!existsSync(path)) return null;
  const db = open(path);
  try {
    const row = db.prepare('SELECT object FROM events WHERE source_id = ?').get(`capture:${id}`) as { object: string | null } | undefined;
    const object = row?.object ? JSON.parse(row.object) : null;
    if (typeof object?.contentUrl !== 'string' || !/^media\/[a-z0-9-]+\.[a-z0-9]+$/.test(object.contentUrl)) return null;
    return { path: join(dirname(path), '..', object.contentUrl), contentType: object.encodingFormat ?? 'application/octet-stream' };
  } finally {
    db.close();
  }
}

/**
 * Saves a capture. Saving the same id again returns the first one unchanged,
 * so an app can retry after a dropped connection without making a duplicate.
 */
export async function saveCapture(capture: Capture, device: string, media?: CaptureMedia): Promise<{ capture: Capture; created: boolean }> {
  const path = await captureDbPath();
  await mkdir(join(path, '..'), { recursive: true });
  const db = open(path);
  try {
    const key = `capture:${capture.id}`;
    const existing = db.prepare('SELECT * FROM events WHERE source_id = ?').get(key) as Record<string, string | null> | undefined;
    if (existing) return { capture: rowToCapture(existing), created: false };
    // The file goes next to the database, under capture/media/, before the row that points at it.
    // From the check above to the insert below nothing awaits, so two tries with one id can't
    // both get here: the second sees the first one's row.
    let contentUrl: string | null = null;
    if (media) {
      contentUrl = `media/${capture.id}.${media.ext}`;
      const file = join(dirname(path), '..', contentUrl);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp-${process.pid}`, media.bytes);
      renameSync(`${file}.tmp-${process.pid}`, file);
    }
    const row: Record<string, string | null> = {
      source_id: key,
      source: 'otso-app',
      type: capture.url && !media ? 'BookmarkAction' : 'CreateAction',
      additionalType: media?.kind ?? null,
      agent: JSON.stringify({ name: device }),
      object: JSON.stringify({
        name: capture.title,
        url: capture.url,
        text: capture.text,
        ...(media ? { contentUrl, encodingFormat: media.contentType, contentSize: media.bytes.length } : {})
      }),
      text: capture.text,
      name: capture.title,
      end_time: capture.date,
      startTime: capture.date,
      date_created: new Date().toISOString(),
      actionStatus: 'CompletedActionStatus'
    };
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO events (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
      ...cols.map((c) => row[c])
    );
  } finally {
    db.close();
  }
  await markChanged();
  return { capture, created: true };
}

/**
 * Tells the Mac that holds the index there is something new, the way a sync
 * does (packages/otso-cli/src/core/changes.ts). This server writes its own
 * marker file, so it never races the CLI on this Mac for the same file.
 */
async function markChanged(): Promise<void> {
  try {
    const host = hostname().replace(/\.local$/, '').replace(/[^A-Za-z0-9._-]/g, '-');
    const device = `${host}-capture`;
    const dir = join(await sourcesDir(), '.otso', 'changes');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${device}.json`);
    const tmp = `${file}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify({ device, at: new Date().toISOString(), sources: [CAPTURE_SOURCE] }) + '\n');
    await rename(tmp, file);
  } catch {
    // The capture is saved; the next sync's marker or `otso index` picks it up.
  }
}
