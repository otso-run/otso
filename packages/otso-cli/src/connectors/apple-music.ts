import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openArchive, parseCsv, type Archive } from '../core/archive.js';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { iso } from '../core/time.js';
import { lastfm } from './lastfm.js';
import type { Connector, RunStats } from './types.js';
import { addStats, shortHash } from './util.js';

/**
 * Apple Music play history from the Apple privacy export (privacy.apple.com,
 * "Apple Media Services information"). The download is a zip that usually
 * holds another zip; both levels are searched.
 *
 * Files read (column names are matched loosely, since Apple renames them):
 *   Apple Music Play Activity.csv            one row per play event, the full history
 *   Apple Music - Play History Daily Tracks  per-day totals, used only when there is
 *                                            no Play Activity file, and to find artists
 *   Apple Music Library Tracks.json          title/album → artist, since newer Play
 *                                            Activity files often leave the artist out
 *
 * A play counts by Last.fm's scrobble rule: the track is longer than 30 seconds
 * and was played for half its length or 4 minutes, whichever comes first.
 * Plays that Last.fm already has (same track within 10 minutes) are kept but
 * marked with the scrobble's id in result.lastfm, and the sources.toml query
 * leaves them out, so a listen shows up once. Re-running the ingest after a
 * Last.fm sync re-checks them.
 */

const MIN_TRACK_MS = 30_000;
const SCROBBLE_CAP_MS = 240_000;
export const LASTFM_WINDOW_MS = 10 * 60_000;

type Row = Record<string, string>;

/** First non-empty value among candidate column names (case/space-insensitive). */
function col(r: Row, ...names: string[]): string {
  for (const n of names) {
    const v = r[n];
    if (v !== undefined && v.trim() !== '') return v.trim();
  }
  const want = names.map(squash);
  for (const [k, v] of Object.entries(r)) {
    if (want.includes(squash(k)) && v.trim() !== '') return v.trim();
  }
  return '';
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "2023-05-01T10:00:00.123Z", "2023-05-01 10:00:00" (UTC) or epoch ms. */
export function parseAppleTime(s: string): number | null {
  if (!s) return null;
  if (/^\d{12,14}$/.test(s)) return Number(s);
  const t = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s.replace(' ', 'T') + 'Z' : s);
  return Number.isNaN(t) ? null : t;
}

/** Lowercase, no accents, no "(feat. …)"/"[Remastered]"/"- 2011 Remaster" tails, letters and digits only. */
export function normalizeTitle(s: string | null | undefined): string {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s[-–]\s.*\b(remaster(ed)?|live|version|edit|mix|mono|stereo)\b.*$/, '')
    .replace(/[([][^)\]]*[)\]]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Last.fm's rule for when a play counts. Unknown track length: 30 seconds played. */
export function countsAsPlay(playedMs: number, trackMs: number | null): boolean {
  if (!(playedMs >= MIN_TRACK_MS)) return false;
  if (!trackMs) return true;
  if (trackMs <= MIN_TRACK_MS) return false;
  return playedMs >= Math.min(trackMs / 2, SCROBBLE_CAP_MS);
}

/** Artist lookups built from the library and the daily-tracks file. */
export class ArtistIndex {
  private byTitleAlbum = new Map<string, string>();
  private byTitle = new Map<string, string | null>();

  add(title: string, album: string, artist: string) {
    if (!title || !artist) return;
    const t = normalizeTitle(title);
    if (album) this.byTitleAlbum.set(`${t}\u0000${normalizeTitle(album)}`, artist);
    const prev = this.byTitle.get(t);
    // A title shared by two artists is ambiguous without the album.
    this.byTitle.set(t, prev === undefined || prev === artist ? artist : null);
  }

  find(title: string, album: string): string {
    const t = normalizeTitle(title);
    return (album && this.byTitleAlbum.get(`${t}\u0000${normalizeTitle(album)}`)) || this.byTitle.get(t) || '';
  }

  get size() {
    return this.byTitle.size;
  }
}

export function libraryArtists(items: any[], index: ArtistIndex) {
  for (const it of Array.isArray(items) ? items : []) {
    index.add(it.Title ?? it.Name ?? '', it.Album ?? '', it.Artist ?? it['Album Artist'] ?? '');
  }
}

/** "Artist - Title" in Track Description; the title is known from other columns. */
function splitDescription(desc: string, title?: string): { artist: string; title: string } | null {
  if (title && desc.endsWith(` - ${title}`)) return { artist: desc.slice(0, -(title.length + 3)), title };
  const i = desc.indexOf(' - ');
  return i > 0 ? { artist: desc.slice(0, i), title: desc.slice(i + 3) } : null;
}

export function playActivityRows(records: Row[], artists: ArtistIndex) {
  const rows = [];
  let skipped = 0;
  for (const r of records) {
    const event = col(r, 'Event Type').toUpperCase();
    if (event && event !== 'PLAY_END') continue;
    const media = col(r, 'Media Type').toUpperCase();
    if (media && media !== 'AUDIO') continue;
    const track = col(r, 'Song Name', 'Content Name', 'Track Name');
    if (!track) continue;
    const played = Number(col(r, 'Play Duration Milliseconds', 'Play Duration In Milliseconds')) || 0;
    const length = Number(col(r, 'Media Duration In Milliseconds', 'Media Duration Milliseconds')) || null;
    if (!countsAsPlay(played, length)) {
      skipped++;
      continue;
    }
    const startMs = parseAppleTime(col(r, 'Event Start Timestamp'));
    const endMs = parseAppleTime(col(r, 'Event End Timestamp', 'Event Received Timestamp'));
    const start = startMs ?? (endMs !== null ? endMs - played : null);
    if (start === null) continue;
    const album = col(r, 'Album Name', 'Container Album Name');
    const artist = col(r, 'Artist Name', 'Container Artist Name') || artists.find(track, album);
    const startTime = iso(start)!;
    rows.push({
      source_id: `play-${startTime}-${shortHash(normalizeTitle(track))}`,
      type: 'ListenAction',
      source: 'apple-music',
      object: { name: track, byArtist: artist ? [{ name: artist }] : [], inAlbum: { name: album }, url: null },
      result: {
        duration_ms: played,
        track_ms: length,
        end_reason: col(r, 'End Reason Type') || null,
        lastfm: null as string | null,
      },
      startTime,
      endTime: iso(endMs ?? start + played),
    });
  }
  return { rows, skipped };
}

/**
 * Per-day rows, for exports without Play Activity. Times are only as precise
 * as the first hour listed for that day.
 */
export function dailyTrackRows(records: Row[]) {
  const rows = [];
  for (const r of records) {
    const date = col(r, 'Date Played');
    const desc = col(r, 'Track Description');
    const m = date.match(/^(\d{4})-?(\d{2})-?(\d{2})$/);
    if (!m || !desc) continue;
    const played = Number(col(r, 'Play Duration Milliseconds')) || 0;
    if (played < MIN_TRACK_MS) continue;
    const hour = Number(col(r, 'Hours').split(/[,\s]+/)[0]) || 0;
    const parts = splitDescription(desc) ?? { artist: '', title: desc };
    const startTime = iso(Date.UTC(+m[1], +m[2] - 1, +m[3], hour))!;
    rows.push({
      source_id: `daily-${m[1]}${m[2]}${m[3]}-${shortHash(normalizeTitle(parts.title), normalizeTitle(parts.artist))}`,
      type: 'ListenAction',
      source: 'apple-music',
      object: { name: parts.title, byArtist: parts.artist ? [{ name: parts.artist }] : [], inAlbum: { name: '' }, url: null },
      result: { duration_ms: played, plays: Number(col(r, 'Play Count')) || 1, precision: 'day', lastfm: null as string | null },
      startTime,
    });
  }
  return rows;
}

export function dailyTrackArtists(records: Row[], index: ArtistIndex) {
  for (const r of records) {
    const parts = splitDescription(col(r, 'Track Description'));
    if (parts) index.add(parts.title, '', parts.artist);
  }
}

interface Scrobble {
  id: string;
  at: number;
  artist: string;
}

/**
 * Mark plays Last.fm already has: same normalized title (and artist, when both
 * sides know it) within LASTFM_WINDOW_MS. Each scrobble matches one play.
 * Returns how many were marked.
 */
export interface ListenRow {
  startTime: string;
  object: { name: string; byArtist: { name: string }[] };
  result: { lastfm: string | null };
}

export function markLastfmDuplicates(rows: ListenRow[], lastfmDb: string | null): number {
  for (const r of rows) r.result.lastfm = null;
  if (!lastfmDb || !existsSync(lastfmDb) || !rows.length) return 0;
  const times = rows.map((r) => Date.parse(r.startTime));
  const from = iso(Math.min(...times) - LASTFM_WINDOW_MS);
  const to = iso(Math.max(...times) + LASTFM_WINDOW_MS);
  const byTitle = new Map<string, Scrobble[]>();
  const db = new Database(lastfmDb, { readonly: true });
  try {
    const hasEvents = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get();
    if (!hasEvents) return 0;
    const scrobbles = db
      .query(
        `SELECT source_id AS id, startTime AS at, json_extract(object, '$.name') AS name,
                json_extract(object, '$.byArtist[0].name') AS artist
         FROM events WHERE startTime BETWEEN ? AND ?`
      )
      .all(from, to) as { id: string; at: string; name: string; artist: string }[];
    for (const s of scrobbles) {
      const key = normalizeTitle(s.name);
      const at = Date.parse(s.at);
      if (!key || Number.isNaN(at)) continue;
      (byTitle.get(key) ?? byTitle.set(key, []).get(key)!).push({ id: s.id, at, artist: normalizeTitle(s.artist) });
    }
  } finally {
    db.close();
  }

  const used = new Set<string>();
  let marked = 0;
  for (const r of rows) {
    const candidates = byTitle.get(normalizeTitle(r.object.name));
    if (!candidates) continue;
    const at = Date.parse(r.startTime);
    const artist = normalizeTitle(r.object.byArtist[0]?.name);
    let best: Scrobble | null = null;
    for (const s of candidates) {
      if (used.has(s.id) || Math.abs(s.at - at) > LASTFM_WINDOW_MS) continue;
      if (artist && s.artist && !artist.includes(s.artist) && !s.artist.includes(artist)) continue;
      if (!best || Math.abs(s.at - at) < Math.abs(best.at - at)) best = s;
    }
    if (best) {
      used.add(best.id);
      r.result.lastfm = best.id;
      marked++;
    }
  }
  return marked;
}

/** The export zip usually holds "Apple_Media_Services.zip" (or parts of it); open those too. */
async function withNested<T>(archive: Archive, fn: (archives: Archive[]) => Promise<T>): Promise<T> {
  const nested: Archive[] = [];
  try {
    for (const z of archive.find(/\.zip$/i)) nested.push(await openArchive(archive.abs(z)));
    return await fn([archive, ...nested]);
  } finally {
    for (const a of nested) await a.dispose();
  }
}

const PLAY_ACTIVITY = /(^|\/)Apple Music Play Activity[^/]*\.csv$/i;
const DAILY_TRACKS = /(^|\/)Apple Music - Play History Daily Tracks[^/]*\.csv$/i;
const LIBRARY_TRACKS = /(^|\/)Apple Music Library Tracks[^/]*\.json$/i;

export const appleMusic: Connector = {
  id: 'apple-music',
  displayName: 'Apple Music',
  description: 'Play history from the Apple privacy export',
  kind: 'export',
  dbPath: 'apple-music/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  exportGuide: {
    url: 'https://privacy.apple.com/',
    steps: [
      'Sign in and choose "Request a copy of your data"',
      'Tick "Apple Media Services information" (that is where Apple Music lives), then continue',
      'Pick the largest file size so the export comes in as few parts as possible',
      'When the email says it is ready, download every part',
    ],
    filePatterns: ['Apple Media Services*.zip', 'Apple_Media_Services*.zip'],
    wait: 'up to 7 days',
  },

  async ingest({ store, log, sourceDir }, archive) {
    return withNested(archive, async (archives) => {
      const files = (re: RegExp) => archives.flatMap((a) => a.find(re).map((f) => ({ a, f })));
      const artists = new ArtistIndex();
      for (const { a, f } of files(LIBRARY_TRACKS)) libraryArtists(await a.readJson(f), artists);
      const daily = [];
      for (const { a, f } of files(DAILY_TRACKS)) daily.push(...parseCsv(await a.readText(f)));
      dailyTrackArtists(daily, artists);
      if (artists.size) log(`${artists.size.toLocaleString()} track titles with a known artist`);

      const activity = files(PLAY_ACTIVITY);
      let rows: (ListenRow & Record<string, unknown>)[] = [];
      for (const { a, f } of activity) {
        const out = playActivityRows(parseCsv(await a.readText(f)), artists);
        rows.push(...out.rows);
        log(`${f}: ${out.rows.length.toLocaleString()} plays (${out.skipped.toLocaleString()} too short to count)`);
      }
      if (!activity.length && daily.length) {
        rows = dailyTrackRows(daily);
        log(`No Play Activity file; using ${rows.length.toLocaleString()} daily track totals`);
      }
      if (!activity.length && !daily.length) {
        throw new Error(
          'No Apple Music play history found. Expected "Apple Music Play Activity.csv" inside the Apple Media Services export.'
        );
      }

      const marked = markLastfmDuplicates(rows, join(dirname(sourceDir), lastfm.dbPath));
      if (marked) log(`${marked.toLocaleString()} plays are already on Last.fm and stay hidden from search`);
      const stats: RunStats = {};
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
      return stats;
    });
  },
};
