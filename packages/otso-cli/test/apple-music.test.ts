import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countsAsPlay, dailyTrackRows, normalizeTitle, parseAppleTime } from '../src/connectors/apple-music.js';
import { EVENTS_TABLE, ChronicleStore } from '../src/core/chronicle.js';
import { runIngest } from '../src/core/runner.js';
import { missingPlays, scrobbleBatches, signParams } from '../src/commands/scrobble.js';
import { runTomlQueries, sandbox, writeFiles } from './helpers.js';

// Synthetic data only: made-up artists and tracks.
const HEADER = [
  'Album Name',
  'Container Artist Name',
  'Song Name',
  'Event Type',
  'Event Start Timestamp',
  'Event End Timestamp',
  'Play Duration Milliseconds',
  'Media Duration In Milliseconds',
  'Media Type',
  'End Reason Type',
].join(',');

const activityCsv = [
  HEADER,
  // Full play, artist in the row
  'First Album,The Examples,Opening Song,PLAY_END,2025-03-01T10:00:00.120Z,2025-03-01T10:03:30.000Z,210000,210000,AUDIO,NATURAL_END_OF_TRACK',
  // PLAY_START rows are dropped; the PLAY_END carries the play
  'First Album,The Examples,Second Song,PLAY_START,2025-03-01T10:04:00Z,,0,200000,AUDIO,',
  // No artist column value: filled from the library JSON by title + album
  'Library Album,,Quiet Tune (feat. Someone),PLAY_END,,2025-03-01T11:05:00Z,300000,300000,AUDIO,NATURAL_END_OF_TRACK',
  // Skipped after 20s: not a play
  'First Album,The Examples,Skipped Song,PLAY_END,2025-03-01T12:00:00Z,2025-03-01T12:00:20Z,20000,200000,AUDIO,TRACK_SKIPPED_FORWARDS',
  // Played 2:10 of a 4:00 track: past half, counts
  'Other Album,Sample Band,Long One,PLAY_END,2025-03-02T09:00:00Z,2025-03-02T09:02:10Z,130000,240000,AUDIO,',
  // Same track Last.fm has a scrobble for, 40 seconds apart
  'Other Album,Sample Band,Already Scrobbled - 2011 Remaster,PLAY_END,2025-03-02T20:00:00Z,2025-03-02T20:03:00Z,180000,180000,AUDIO,',
  // Video plays are left out
  ',Sample Band,A Music Video,PLAY_END,2025-03-03T08:00:00Z,2025-03-03T08:04:00Z,240000,240000,VIDEO,',
  // Lyrics display events are not plays
  'First Album,The Examples,Opening Song,LYRIC_DISPLAY,2025-03-01T10:00:00Z,,0,210000,AUDIO,',
].join('\n');

const library = [{ Title: 'Quiet Tune (feat. Someone)', Artist: 'Library Artist', Album: 'Library Album' }];

const dailyCsv = [
  'Country,Track Identifier,Media type,Date Played,Hours,Play Duration Milliseconds,Source Type,Play Count,Skip Count,Track Description',
  'US,1,AUDIO,20250301,"10, 11",420000,IPHONE,2,0,The Examples - Opening Song',
].join('\n');

async function makeExport() {
  const inner = writeFiles(mkdtempSync(join(tmpdir(), 'am-inner-')), {
    'Apple_Media_Services/Apple Music Activity/Apple Music Play Activity.csv': activityCsv,
    'Apple_Media_Services/Apple Music Activity/Apple Music Library Tracks.json': JSON.stringify(library),
    'Apple_Media_Services/Apple Music Activity/Apple Music - Play History Daily Tracks.csv': dailyCsv,
  });
  const outer = mkdtempSync(join(tmpdir(), 'am-outer-'));
  const folder = join(outer, 'Apple Media Services information');
  execFileSync('mkdir', ['-p', folder]);
  execFileSync('zip', ['-qr', join(folder, 'Apple_Media_Services.zip'), '.'], { cwd: inner });
  const zip = join(mkdtempSync(join(tmpdir(), 'am-dl-')), 'Apple Media Services information.zip');
  execFileSync('zip', ['-qr', zip, '.'], { cwd: outer });
  return zip;
}

function seedLastfm(sources: string) {
  const store = ChronicleStore.open(join(sources, 'lastfm/chronicle/chronicle.db'));
  store.upsert(EVENTS_TABLE, [
    {
      source_id: 'scrobble-2025-03-02T20:00:40Z-x',
      type: 'ListenAction',
      source: 'lastfm',
      object: { name: 'Already Scrobbled', byArtist: [{ name: 'Sample Band' }], inAlbum: { name: 'Other Album' } },
      startTime: '2025-03-02T20:00:40Z',
    },
  ]);
  store.close();
}

describe('apple-music', () => {
  test('nested export zip → listens, with artists filled and Last.fm duplicates hidden', async () => {
    const { sources } = sandbox();
    seedLastfm(sources);
    const zip = await makeExport();
    const logs: string[] = [];
    const [first] = await runIngest('apple-music', [zip], { log: (m) => logs.push(m) });
    expect(first.stats.events.inserted).toBe(4);
    const [second] = await runIngest('apple-music', [zip]);
    expect(second.stats.events.inserted).toBe(0);
    expect(logs.some((l) => l.includes('already on Last.fm'))).toBe(true);

    const rows = runTomlQueries('apple-music', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual([
      'Library Artist - Quiet Tune (feat. Someone)',
      'Sample Band - Long One',
      'The Examples - Opening Song',
    ]);
    for (const r of rows) {
      expect(r.external_id).toBeTruthy();
      expect(r.occurred_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }
    // Start time missing: end minus played duration
    expect(rows.find((r: any) => r.title.includes('Quiet Tune')).occurred_at).toBe('2025-03-01T11:00:00Z');
  });

  test('re-ingesting after Last.fm gains a scrobble hides that play too', async () => {
    const { sources } = sandbox();
    const zip = await makeExport();
    await runIngest('apple-music', [zip]);
    expect(runTomlQueries('apple-music', sources)).toHaveLength(4);
    seedLastfm(sources);
    await runIngest('apple-music', [zip]);
    expect(runTomlQueries('apple-music', sources)).toHaveLength(3);
  });

  test('scrobble dry run lists plays Last.fm is missing', async () => {
    const { sources } = sandbox();
    seedLastfm(sources);
    await runIngest('apple-music', [await makeExport()]);
    const store = ChronicleStore.open(join(sources, 'apple-music/chronicle/chronicle.db'));
    const plays = missingPlays(store);
    store.close();
    expect(plays.map((p) => p.track)).toEqual(['Opening Song', 'Quiet Tune (feat. Someone)', 'Long One']);
    const [batch] = scrobbleBatches(plays, { apiKey: 'k', apiSecret: 's', sessionKey: 'sk' });
    expect(batch['artist[0]']).toBe('The Examples');
    expect(batch['timestamp[0]']).toBe(String(Date.parse('2025-03-01T10:00:00Z') / 1000));
    expect(batch['duration[2]']).toBe('240');
    const { api_sig, format, ...rest } = batch;
    expect(api_sig).toBe(signParams(rest, 's'));
  });

  test('daily tracks are used when there is no Play Activity file', () => {
    const rows = dailyTrackRows([
      { 'Date Played': '20250301', Hours: '14, 15', 'Play Duration Milliseconds': '400000', 'Play Count': '2', 'Track Description': 'Some Artist - A Song' },
      { 'Date Played': '20250302', Hours: '9', 'Play Duration Milliseconds': '1000', 'Track Description': 'Some Artist - Too Short' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].object).toMatchObject({ name: 'A Song', byArtist: [{ name: 'Some Artist' }] });
    expect(rows[0].startTime).toBe('2025-03-01T14:00:00Z');
  });

  test('helpers', () => {
    expect(countsAsPlay(20_000, 200_000)).toBe(false);
    expect(countsAsPlay(100_000, 200_000)).toBe(true);
    expect(countsAsPlay(240_000, 900_000)).toBe(true); // 4 minutes of a long track
    expect(countsAsPlay(25_000, 25_000)).toBe(false); // track under 30s
    expect(countsAsPlay(45_000, null)).toBe(true);
    expect(normalizeTitle('Already Scrobbled - 2011 Remaster')).toBe(normalizeTitle('Already Scrobbled'));
    expect(normalizeTitle('Café (feat. X) [Live]')).toBe('cafe');
    expect(parseAppleTime('2025-03-01 10:00:00')).toBe(Date.UTC(2025, 2, 1, 10));
    expect(parseAppleTime('1740823200000')).toBe(Date.UTC(2025, 2, 1, 10));
  });

  test('signature matches Last.fm’s documented scheme', () => {
    // md5("api_keyxxxmethodauth.getSessiontokenyyy" + "secret")
    const sig = signParams({ method: 'auth.getSession', api_key: 'xxx', token: 'yyy', format: 'json' }, 'secret');
    const expected = new Bun.CryptoHasher('md5').update('api_keyxxxmethodauth.getSessiontokenyyysecret').digest('hex');
    expect(sig).toBe(expected);
  });
});
