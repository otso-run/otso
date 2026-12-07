import { createHash, randomBytes } from 'node:crypto';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { saveCredentials, type Credentials } from '../core/credentials.js';
import { getJson, HttpError } from '../core/http.js';
import { redirectUri, waitForAuthorizationCode } from '../core/oauth.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Oura ring data through the official v2 API.
 *
 * Oura retired personal access tokens in December 2025, so signing in uses
 * OAuth with your own registered app and the server-side authorization-code
 * flow (with PKCE). That flow is the one that hands out a refresh token; the
 * client-only flow's tokens die after 30 days. Oura's refresh tokens are
 * single-use, so every sync saves the new one straight away.
 *
 * One events row per daily summary (sleep, readiness, activity, stress,
 * SpO2), per sleep period, workout, session (Moments) and tag. Later syncs
 * re-read the last few days too, because Oura revises recent scores.
 */

const AUTHORIZE = 'https://cloud.ouraring.com/oauth/authorize';
const TOKEN = 'https://api.ouraring.com/oauth/token';
const API = 'https://api.ouraring.com/v2/usercollection';
const SCOPES = 'email personal daily heartrate workout tag session spo2';
const FIRST_DAY = '2015-01-01';
const CURSOR = 'last_day';
const REVISE_DAYS = 3;

interface Collection {
  path: string;
  type: string;
  additionalType: string;
  /** One-line summary for search. */
  name: (d: any) => string;
  start: (d: any) => string | null;
  end?: (d: any) => string | null;
}

const hours = (s?: number | null) => (typeof s === 'number' ? `${(s / 3600).toFixed(1)} h` : null);
const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(', ');
const label = (s?: string | null) => (s ? s.replace(/_/g, ' ') : '');

export const OURA_COLLECTIONS: Collection[] = [
  { path: 'daily_sleep', type: 'ExerciseAction', additionalType: 'Sleep score', name: (d) => `Sleep score ${d.score ?? '–'}`, start: (d) => d.day },
  { path: 'daily_readiness', type: 'ExerciseAction', additionalType: 'Readiness', name: (d) => join(`Readiness ${d.score ?? '–'}`, typeof d.temperature_deviation === 'number' && `temperature ${d.temperature_deviation >= 0 ? '+' : ''}${d.temperature_deviation.toFixed(2)} °C`), start: (d) => d.day },
  { path: 'daily_activity', type: 'ExerciseAction', additionalType: 'Activity', name: (d) => join(`Activity ${d.score ?? '–'}`, d.steps != null && `${Number(d.steps).toLocaleString('en-US')} steps`, d.active_calories != null && `${d.active_calories} active kcal`), start: (d) => d.day },
  { path: 'daily_stress', type: 'ExerciseAction', additionalType: 'Stress', name: (d) => join(`Stress: ${label(d.day_summary) || 'no summary'}`, hours(d.stress_high) && `${hours(d.stress_high)} stressed`, hours(d.recovery_high) && `${hours(d.recovery_high)} restored`), start: (d) => d.day },
  { path: 'daily_spo2', type: 'ExerciseAction', additionalType: 'SpO2', name: (d) => join(`SpO2 ${d.spo2_percentage?.average != null ? `${Number(d.spo2_percentage.average).toFixed(1)}%` : '–'}`, d.breathing_disturbance_index != null && `breathing disturbance ${d.breathing_disturbance_index}`), start: (d) => d.day },
  {
    path: 'sleep',
    type: 'ExerciseAction',
    additionalType: 'Sleep',
    name: (d) => join(d.type === 'long_sleep' ? 'Sleep' : label(d.type) || 'Sleep', hours(d.total_sleep_duration), d.efficiency != null && `${d.efficiency}% efficiency`, d.lowest_heart_rate != null && `lowest HR ${d.lowest_heart_rate}`, d.average_hrv != null && `HRV ${d.average_hrv}`),
    start: (d) => d.bedtime_start ?? d.day,
    end: (d) => d.bedtime_end ?? null,
  },
  {
    path: 'workout',
    type: 'ExerciseAction',
    additionalType: 'Workout',
    name: (d) => join(d.label || label(d.activity) || 'Workout', d.intensity, d.distance ? `${(d.distance / 1000).toFixed(2)} km` : null, d.calories != null && `${Math.round(d.calories)} kcal`),
    start: (d) => d.start_datetime ?? d.day,
    end: (d) => d.end_datetime ?? null,
  },
  { path: 'session', type: 'ExerciseAction', additionalType: 'Session', name: (d) => join(label(d.type) || 'Session', d.mood && `mood: ${label(d.mood)}`), start: (d) => d.start_datetime ?? d.day, end: (d) => d.end_datetime ?? null },
  {
    path: 'enhanced_tag',
    type: 'CreateAction',
    additionalType: 'Tag',
    name: (d) => join(d.custom_name || label(d.tag_type_code) || 'Tag', d.comment),
    start: (d) => d.start_time ?? d.start_day,
    end: (d) => d.end_time ?? d.end_day ?? null,
  },
];

/** Drop the big per-minute sample series; keep scores, durations and contributors. */
function summary(d: any) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d ?? {})) {
    if (v && typeof v === 'object' && 'items' in (v as any)) continue;
    if (/^(class_5_min|movement_30_sec|sleep_phase_5_min|sleep_phase_30_sec|met)$/.test(k)) continue;
    out[k] = v;
  }
  return out;
}

export function ouraRow(c: Collection, d: any) {
  return {
    source_id: `oura-${c.path}-${d.id}`,
    type: c.type,
    source: 'oura',
    additionalType: c.additionalType,
    name: c.name(d),
    startTime: iso(c.start(d)) ?? c.start(d),
    endTime: c.end ? iso(c.end(d)) : null,
    object: { kind: c.path, day: d.day ?? d.start_day ?? null, ...summary(d) },
  };
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function token(creds: Credentials, body: Record<string, string>) {
  return getJson<any>(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...body, client_id: creds.clientId, client_secret: creds.clientSecret }).toString(),
    retries: 2,
  });
}

/** A fresh access token; saves the new single-use refresh token before anything else can fail. */
async function accessToken(creds: Credentials): Promise<string> {
  if (!creds.refreshToken) throw new Error('Not signed in to Oura. Run: otso auth oura');
  let t: any;
  try {
    t = await token(creds, { grant_type: 'refresh_token', refresh_token: creds.refreshToken });
  } catch (err) {
    if (err instanceof HttpError && (err.status === 400 || err.status === 401)) {
      throw new Error('Oura did not accept the saved sign-in (it may have been revoked). Run: otso auth oura');
    }
    throw err;
  }
  if (!t?.access_token) throw new Error('Oura did not return an access token. Run: otso auth oura');
  if (t.refresh_token && t.refresh_token !== creds.refreshToken) {
    creds.refreshToken = t.refresh_token;
    await saveCredentials('oura', { ...creds });
  }
  return t.access_token;
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

async function* pages(path: string, bearer: string, start: string, end: string) {
  let next: string | null = null;
  do {
    const p = new URLSearchParams({ start_date: start, end_date: end });
    if (next) p.set('next_token', next);
    const res: any = await getJson(`${API}/${path}?${p}`, { headers: { Authorization: `Bearer ${bearer}` } });
    yield (res?.data ?? []) as any[];
    next = res?.next_token ?? null;
  } while (next);
}

export const oura: Connector = {
  id: 'oura',
  displayName: 'Oura',
  description: 'Sleep, readiness, activity, workouts and tags from your ring',
  kind: 'api',
  dbPath: 'oura/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://cloud.ouraring.com/oauth/applications',
    instructions: [
      'Register an app at cloud.ouraring.com/oauth/applications (any name; it stays unapproved, which allows up to 10 users).',
      'Set its redirect URI to http://127.0.0.1:8765/callback and tick every scope.',
      'Enter its client id and secret; your browser then opens so you can approve access.',
      'The API needs an active Oura Membership for Gen3 and later rings.',
    ],
    fields: [
      { name: 'clientId', label: 'Client ID' },
      { name: 'clientSecret', label: 'Client secret', secret: true },
    ],
    async verify(creds) {
      if (!creds.refreshToken) {
        const verifier = b64url(randomBytes(32));
        const challenge = b64url(createHash('sha256').update(verifier).digest());
        const authorize = new URL(AUTHORIZE);
        authorize.search = new URLSearchParams({
          response_type: 'code',
          client_id: creds.clientId,
          redirect_uri: redirectUri(),
          scope: SCOPES,
          code_challenge: challenge,
          code_challenge_method: 'S256',
        }).toString();
        const code = await waitForAuthorizationCode({ authorizeUrl: authorize.toString(), log: console.log });
        const t = await token(creds, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: verifier });
        if (!t?.refresh_token) throw new Error('Oura did not return a refresh token. Check the app uses the server-side flow.');
        creds.refreshToken = t.refresh_token;
        const me = await getJson<any>(`${API}/personal_info`, { headers: { Authorization: `Bearer ${t.access_token}` } }).catch(() => null);
        return me?.email || 'Oura';
      }
      const bearer = await accessToken(creds);
      const me = await getJson<any>(`${API}/personal_info`, { headers: { Authorization: `Bearer ${bearer}` } }).catch(() => null);
      return me?.email || 'Oura';
    },
  },

  async sync({ store, credentials, full, log }) {
    const bearer = await accessToken(credentials);
    const last = full ? null : store.getState(CURSOR);
    const today = new Date().toISOString().slice(0, 10);
    // end_date is exclusive for some collections; ask for tomorrow.
    const end = addDays(today, 1);
    const start = last ? addDays(last, -REVISE_DAYS) : FIRST_DAY;
    const stats: RunStats = {};
    const counts: string[] = [];

    for (const c of OURA_COLLECTIONS) {
      let n = 0;
      // A year at a time keeps every request small.
      for (let from = start; from < end; from = addDays(from, 365)) {
        const to = addDays(from, 365) < end ? addDays(from, 365) : end;
        try {
          for await (const data of pages(c.path, bearer, from, to)) {
            addStats(stats, 'events', store.upsert(EVENTS_TABLE, data.filter((d) => d?.id).map((d) => ouraRow(c, d))));
            n += data.length;
          }
        } catch (err) {
          // A scope left unticked, or a collection the ring doesn't record.
          if (err instanceof HttpError && (err.status === 401 || err.status === 403 || err.status === 404)) {
            log(`${c.path}: not available (${err.status}), skipped`);
            break;
          }
          throw err;
        }
      }
      if (n) counts.push(`${n.toLocaleString()} ${c.path.replace(/_/g, ' ')}`);
    }
    store.setState(CURSOR, today);
    log(counts.length ? counts.join(', ') : 'Nothing new');
    return stats;
  },
};
