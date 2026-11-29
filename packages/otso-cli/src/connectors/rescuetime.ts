import { EVENTS_TABLE, type TableDef } from '../core/chronicle.js';
import { getJson, HttpError } from '../core/http.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * RescueTime time tracking through the Analytic Data API (API key).
 *
 * Two tables: rescuetime_activity has seconds per app or site per day, with
 * its category and productivity score, and the events table has one row per
 * day: total time, the productivity pulse and that day's top activities,
 * which is what search shows. Later syncs re-read the last week, since
 * RescueTime keeps logging into today and can backfill from other devices.
 * How far back the data goes depends on the plan (free plans keep 3 months).
 */

const API = 'https://www.rescuetime.com/anapi';
const FIRST_DAY = '2008-01-01';
const CHUNK_DAYS = 90;
const REVISIT_DAYS = 7;
const CURSOR = 'last_day';

export const RESCUETIME_ACTIVITY: TableDef = {
  name: 'rescuetime_activity',
  key: 'source_id',
  columns: ['source_id', 'day', 'activity', 'category', 'productivity', 'seconds'],
};

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const PRODUCTIVITY: Record<string, string> = { '2': 'very productive', '1': 'productive', '0': 'neutral', '-1': 'distracting', '-2': 'very distracting' };

/** Analytic Data rows by their row_headers, whatever order RescueTime sends. */
export function activityRows(res: any) {
  const h: string[] = (res?.row_headers ?? []).map((x: string) => x.toLowerCase());
  const at = (name: RegExp) => h.findIndex((x) => name.test(x));
  const [iDate, iSecs, iAct, iCat, iProd] = [at(/^date/), at(/time spent/), at(/^activity/), at(/^category/), at(/^productivity/)];
  return (res?.rows ?? []).map((r: any[]) => {
    const day = String(r[iDate] ?? '').slice(0, 10);
    const activity = String(r[iAct] ?? '');
    return {
      source_id: `rt-${day}-${activity}`,
      day,
      activity,
      category: iCat >= 0 ? r[iCat] : null,
      productivity: iProd >= 0 ? Number(r[iProd]) : null,
      seconds: Number(r[iSecs]) || 0,
    };
  });
}

const fmt = (s: number) => (s >= 3600 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 60)} min`);

/** One events row per day, summarising its activity rows. */
export function dayRows(rows: { day: string; activity: string; category: string | null; productivity: number | null; seconds: number }[]) {
  const byDay = new Map<string, typeof rows>();
  rows = rows.map((r) => ({ ...r, seconds: Number(r.seconds) || 0, productivity: r.productivity == null ? null : Number(r.productivity) }));
  for (const r of rows) (byDay.get(r.day) ?? byDay.set(r.day, []).get(r.day)!).push(r);
  return [...byDay].map(([day, list]) => {
    const total = list.reduce((n, r) => n + r.seconds, 0);
    // RescueTime's productivity pulse: weighted share of time, 0-100.
    const weights: Record<number, number> = { 2: 1, 1: 0.75, 0: 0.5, [-1]: 0.25, [-2]: 0 };
    const pulse = total ? Math.round((100 * list.reduce((n, r) => n + r.seconds * (weights[r.productivity ?? 0] ?? 0.5), 0)) / total) : null;
    const top = [...list].sort((a, b) => b.seconds - a.seconds).slice(0, 15);
    return {
      source_id: `rescuetime-${day}`,
      type: 'UseAction',
      source: 'rescuetime',
      additionalType: 'Day',
      name: `${fmt(total)} tracked${pulse != null ? `, productivity pulse ${pulse}` : ''}`,
      text: top.map((r) => `${r.activity} (${r.category ?? 'uncategorised'}, ${PRODUCTIVITY[String(r.productivity)] ?? 'neutral'}): ${fmt(r.seconds)}`).join('\n'),
      startTime: `${day}T12:00:00Z`,
      object: { day, seconds: total, pulse, activities: list.length },
    };
  });
}

export const rescueTime: Connector = {
  id: 'rescuetime',
  displayName: 'RescueTime',
  description: 'Time spent per app and site, by day',
  kind: 'api',
  dbPath: 'rescuetime/chronicle/chronicle.db',
  tables: [EVENTS_TABLE, RESCUETIME_ACTIVITY],

  auth: {
    setupUrl: 'https://www.rescuetime.com/anapi/manage',
    instructions: ['Open rescuetime.com/anapi/manage, create a new API key (any label), then copy it.'],
    fields: [{ name: 'accessToken', label: 'API key', secret: true }],
    async verify(creds) {
      const p = new URLSearchParams({ key: creds.accessToken, format: 'json' });
      const res = await getJson<any>(`${API}/daily_summary_feed?${p}`).catch((err) => {
        if (err instanceof HttpError) throw new Error('RescueTime did not accept the key');
        throw err;
      });
      if (!Array.isArray(res)) throw new Error('RescueTime did not accept the key');
      return 'RescueTime';
    },
  },

  async sync({ store, credentials, full, log }) {
    const last = full ? null : store.getState(CURSOR);
    const today = new Date().toISOString().slice(0, 10);
    const stats: RunStats = {};
    let n = 0;
    for (let from = last ? addDays(last, -REVISIT_DAYS) : FIRST_DAY; from <= today; from = addDays(from, CHUNK_DAYS)) {
      const to = addDays(from, CHUNK_DAYS - 1) < today ? addDays(from, CHUNK_DAYS - 1) : today;
      const p = new URLSearchParams({
        key: credentials.accessToken,
        format: 'json',
        perspective: 'interval',
        resolution_time: 'day',
        restrict_kind: 'activity',
        restrict_begin: from,
        restrict_end: to,
      });
      const rows = activityRows(await getJson<any>(`${API}/data?${p}`));
      if (!rows.length) continue;
      addStats(stats, 'rescuetime_activity', store.upsert(RESCUETIME_ACTIVITY, rows));
      // Re-summarise each touched day from everything stored for it.
      const days: string[] = [...new Set<string>(rows.map((r: any) => String(r.day)))];
      const all = store.db.query(`SELECT * FROM rescuetime_activity WHERE day IN (${days.map(() => '?').join(',')})`).all(...days) as any[];
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, dayRows(all)));
      n += days.length;
    }
    store.setState(CURSOR, today);
    log(`${n.toLocaleString()} days with activity`);
    return stats;
  },
};
