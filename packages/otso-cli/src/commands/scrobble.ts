import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appleMusic } from '../connectors/apple-music.js';
import { ChronicleStore } from '../core/chronicle.js';
import { loadCredentials, saveCredentials, type Credentials } from '../core/credentials.js';
import { getJson } from '../core/http.js';
import { displayPath, getSourcesDir } from '../core/paths.js';
import { ask } from './prompt.js';

/**
 * Opt-in: send Apple Music plays that Last.fm doesn't have to Last.fm.
 *
 *   otso scrobble apple-music              dry run: count what's missing, by year
 *   otso scrobble apple-music --csv f.csv  also write them to a CSV
 *   otso scrobble apple-music --send       actually scrobble (asks first)
 *
 * Last.fm ignores scrobbles whose timestamp is too far in the past (ignored
 * code 3), commonly two weeks, so --send only offers plays newer than
 * --max-age-days. Older history stays searchable in otso either way. Sending
 * needs the Last.fm app's shared secret and a session key; --send walks you
 * through getting one and saves it with the other Last.fm credentials.
 */

const API = 'https://ws.audioscrobbler.com/2.0/';
const BATCH = 50;
const STATE_KEY = 'lastfm_scrobbled_through';

export interface Candidate {
  artist: string;
  track: string;
  album: string;
  startTime: string;
  durationMs: number | null;
}

/** Plays with a known artist and exact time that Last.fm doesn't already have. */
export function missingPlays(store: ChronicleStore, after: string | null = null): Candidate[] {
  const rows = store.db
    .query(
      `SELECT json_extract(object, '$.byArtist[0].name') AS artist, json_extract(object, '$.name') AS track,
              COALESCE(json_extract(object, '$.inAlbum.name'), '') AS album, startTime,
              json_extract(result, '$.track_ms') AS durationMs
       FROM events
       WHERE source_id LIKE 'play-%' AND json_extract(result, '$.lastfm') IS NULL
         AND COALESCE(json_extract(object, '$.byArtist[0].name'), '') != ''
         AND (?1 IS NULL OR startTime > ?1)
       ORDER BY startTime`
    )
    .all(after) as Candidate[];
  return rows;
}

/** Last.fm's api_sig: md5 of the params sorted by name, as name+value, then the secret. */
export function signParams(params: Record<string, string>, secret: string): string {
  const base = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback')
    .sort()
    .map((k) => k + params[k])
    .join('');
  return createHash('md5').update(base + secret, 'utf8').digest('hex');
}

export function scrobbleBatches(plays: Candidate[], creds: Credentials): Record<string, string>[] {
  const out = [];
  for (let i = 0; i < plays.length; i += BATCH) {
    const p: Record<string, string> = { method: 'track.scrobble', api_key: creds.apiKey, sk: creds.sessionKey };
    plays.slice(i, i + BATCH).forEach((play, j) => {
      p[`artist[${j}]`] = play.artist;
      p[`track[${j}]`] = play.track;
      p[`timestamp[${j}]`] = String(Math.floor(Date.parse(play.startTime) / 1000));
      if (play.album) p[`album[${j}]`] = play.album;
      if (play.durationMs) p[`duration[${j}]`] = String(Math.round(play.durationMs / 1000));
      p[`chosenByUser[${j}]`] = '1';
    });
    p.api_sig = signParams(p, creds.apiSecret);
    p.format = 'json';
    out.push(p);
  }
  return out;
}

async function call(params: Record<string, string>, secret: string, post = false) {
  const p = { ...params, api_sig: signParams(params, secret), format: 'json' };
  const res = post
    ? await getJson<any>(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(p).toString(),
      })
    : await getJson<any>(`${API}?${new URLSearchParams(p)}`);
  if (res?.error) throw new Error(`Last.fm: ${res.message ?? res.error}`);
  return res;
}

/** Desktop auth: get a token, have the user approve it on last.fm, trade it for a session key. */
async function ensureSession(creds: Credentials): Promise<Credentials> {
  if (!creds.apiSecret) {
    console.log('\n  Sending scrobbles needs the shared secret shown with your API key at last.fm/api/accounts.');
    creds.apiSecret = await ask('  Shared secret: ', { secret: true });
  }
  if (!creds.sessionKey) {
    const { token } = await call({ method: 'auth.getToken', api_key: creds.apiKey }, creds.apiSecret);
    console.log(`\n  Approve otso on Last.fm: https://www.last.fm/api/auth/?api_key=${creds.apiKey}&token=${token}`);
    await ask('  Press Enter once you have allowed access… ');
    const res = await call({ method: 'auth.getSession', api_key: creds.apiKey, token }, creds.apiSecret);
    creds.sessionKey = res.session?.key;
    if (!creds.sessionKey) throw new Error('Last.fm did not return a session key');
  }
  await saveCredentials('lastfm', creds);
  return creds;
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export async function scrobbleCommand(
  source: string,
  opts: { send?: boolean; csv?: string; maxAgeDays?: string; yes?: boolean }
) {
  if (source !== 'apple-music') throw new Error('Only apple-music can be scrobbled for now: otso scrobble apple-music');
  const path = join(getSourcesDir(), appleMusic.dbPath);
  if (!existsSync(path)) throw new Error('No Apple Music history yet. Run: otso ingest apple-music <export.zip>');
  const store = ChronicleStore.open(path);
  try {
    const sentThrough = store.getState(STATE_KEY);
    const plays = missingPlays(store, sentThrough);
    const byYear = new Map<string, number>();
    for (const p of plays) byYear.set(p.startTime.slice(0, 4), (byYear.get(p.startTime.slice(0, 4)) ?? 0) + 1);
    console.log(`\n  ${plays.length.toLocaleString()} Apple Music plays are not on Last.fm`);
    for (const [y, n] of [...byYear].sort()) console.log(`    ${y}  ${n.toLocaleString()}`);

    if (opts.csv) {
      const lines = ['artist,track,album,timestamp', ...plays.map((p) => [p.artist, p.track, p.album, p.startTime].map(csvCell).join(','))];
      await writeFile(opts.csv, lines.join('\n') + '\n');
      console.log(`  Wrote ${displayPath(opts.csv)}`);
    }
    if (!opts.send) {
      console.log('\n  Nothing was sent. Add --send to scrobble the recent ones.');
      return;
    }

    const maxAgeDays = Number(opts.maxAgeDays ?? 14);
    const cutoff = Date.now() - maxAgeDays * 86_400_000;
    const recent = plays.filter((p) => Date.parse(p.startTime) >= cutoff);
    console.log(`  ${recent.length.toLocaleString()} of them are from the last ${maxAgeDays} days, which Last.fm still accepts.`);
    if (!recent.length) return;
    const creds = await loadCredentials('lastfm');
    if (!creds?.apiKey) throw new Error('Connect Last.fm first: otso auth lastfm');
    if (!opts.yes && !/^y/i.test(await ask(`  Scrobble ${recent.length} plays to Last.fm? [y/N] `))) return;
    const session = await ensureSession(creds);

    let accepted = 0;
    let ignored = 0;
    for (const [i, batch] of scrobbleBatches(recent, session).entries()) {
      const res = await getJson<any>(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(batch).toString(),
      });
      if (res?.error) throw new Error(`Last.fm: ${res.message ?? res.error}`);
      accepted += Number(res.scrobbles?.['@attr']?.accepted ?? 0);
      ignored += Number(res.scrobbles?.['@attr']?.ignored ?? 0);
      // Remember progress per batch, so a re-run never sends a play twice.
      store.setState(STATE_KEY, recent[Math.min((i + 1) * BATCH, recent.length) - 1].startTime);
    }
    console.log(`  ✓ Last.fm accepted ${accepted}, ignored ${ignored}. Run otso sync lastfm to bring them back in.`);
  } finally {
    store.close();
  }
}
