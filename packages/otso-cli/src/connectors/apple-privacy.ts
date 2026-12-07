import { openArchive, parseCsv, type Archive } from '../core/archive.js';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, shortHash } from './util.js';

/**
 * The rest of the Apple "Data and Privacy" export (privacy.apple.com), next
 * to Apple Music, which has its own source (`otso ingest apple-music`, which
 * reads the same zip). Parts read here:
 *
 *   Game Center        Game Center/Game Center Data.json: games you played
 *                      and achievements, with dates
 *   Purchases          App Store, iTunes, Books and TV purchase history CSVs
 *                      ("... Purchase History.csv", "Store Transaction ...")
 *   Sign-ins           Apple ID sign-in and device activity CSVs, with the
 *                      service, IP-based location and time
 *
 * Apple renames files and columns between exports, so files are matched by
 * name pattern and columns by several likely names. Checked against a real
 * export from late 2026: Game Center keeps games under `game_state` with
 * "MM/DD/YYYY HH:MM:SS" UTC dates and `achievements_title`, and sign-ins
 * have "Logged In Date". Nested zips (the export usually holds one zip per
 * category) are opened too.
 */

type Row = Record<string, string>;
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** First non-empty value among candidate column names, matched loosely. */
export function col(r: Row, ...names: string[]): string {
  const want = names.map(squash);
  for (const w of want) for (const [k, v] of Object.entries(r)) if (squash(k) === w && v?.trim()) return v.trim();
  return '';
}

/**
 * Apple's dates: ISO strings, or "MM/DD/YYYY HH:MM:SS" in UTC (Game Center),
 * which Date would otherwise read as local time.
 */
export function appleDate(v: unknown): string | null {
  const m = typeof v === 'string' && v.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const [, mo, d, y, h = '0', mi = '0', s = '0'] = m;
    return iso(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
  }
  return iso(v as string);
}

export function gameCenterRows(data: any) {
  const rows = [];
  const games: any[] = data?.game_state ?? data?.games_state ?? data?.games ?? data?.gamesState ?? [];
  for (const g of games) {
    const game = g.game_name ?? g.gameName ?? g.name;
    if (!game) continue;
    const played = appleDate(g.last_played_utc ?? g.lastPlayedUtc ?? g.last_played);
    rows.push({
      source_id: `gc-game-${shortHash(game)}`,
      type: 'PlayAction',
      source: 'apple-privacy',
      additionalType: 'Game',
      name: game,
      text: '',
      startTime: played,
      object: { kind: 'game', achievements: (g.achievements ?? []).length },
    });
    for (const a of g.achievements ?? []) {
      const name = a.achievements_title ?? a.achievement_title ?? a.achievement_name ?? a.achievementName ?? a.name ?? a.title;
      const pct = Number(a.percentage_complete ?? a.percentComplete ?? 100);
      if (!name || pct < 100) continue;
      rows.push({
        source_id: `gc-ach-${shortHash(game, name)}`,
        type: 'AchieveAction',
        source: 'apple-privacy',
        additionalType: 'Achievement',
        name: `${game}: ${name}`,
        text: a.description ?? '',
        startTime: appleDate(a.last_update_utc ?? a.lastUpdateUtc ?? a.date) ?? played,
        object: { kind: 'achievement', game },
      });
    }
  }
  return rows;
}

export function purchaseRows(records: Row[], file: string) {
  return records
    .map((r) => {
      const title = col(r, 'Item Description', 'Content Title', 'Item Title', 'Title', 'Item Name', 'Description', 'Product Name');
      const date = iso(col(r, 'Item Purchased Date', 'Purchase Date', 'Order Date', 'Transaction Date', 'Content Purchase Date', 'Date'));
      if (!title || !date) return null;
      const id = col(r, 'Web Order Line Item ID', 'Order ID', 'Order Number', 'Invoice Number', 'Transaction ID');
      return {
        source_id: `apple-buy-${shortHash(id, title, date)}`,
        type: 'BuyAction',
        source: 'apple-privacy',
        additionalType: 'Purchase',
        name: title,
        text: [col(r, 'Seller', 'Artist', 'Developer', 'Publisher'), col(r, 'Media Type', 'Content Type', 'Item Type', 'Product Type')].filter(Boolean).join(' · '),
        startTime: date,
        object: {
          kind: 'purchase',
          price: col(r, 'Item Price', 'Price', 'Invoice Item Amount', 'Amount', 'Total', 'Invoice Item Total') || null,
          currency: col(r, 'Currency', 'Currency Code') || null,
          order: id || null,
          file: file.split('/').pop(),
        },
      };
    })
    .filter(Boolean);
}

export function signInRows(records: Row[], file: string) {
  return records
    .map((r) => {
      const at = appleDate(col(r, 'Logged In Date', 'Sign In Date', 'Date', 'Timestamp', 'Activity Date', 'Event Date', 'Date Time'));
      if (!at) return null;
      const service = col(r, 'Application', 'Service', 'App Name', 'Client', 'Application Name', 'Activity') || 'Apple ID';
      const where = [col(r, 'City'), col(r, 'State', 'Region'), col(r, 'Country', 'Country Code')].filter(Boolean).join(', ') || col(r, 'Location');
      const device = col(r, 'Device', 'Device Name', 'Device Model', 'User Agent');
      return {
        source_id: `apple-signin-${shortHash(at, service, col(r, 'IP Address', 'IP'))}`,
        type: 'UseAction',
        source: 'apple-privacy',
        additionalType: 'Sign-in',
        name: `Signed in: ${service}`,
        text: [where, device].filter(Boolean).join(' · '),
        startTime: at,
        object: { kind: 'sign-in', ip: col(r, 'IP Address', 'IP') || null, location: where || null, file: file.split('/').pop() },
      };
    })
    .filter(Boolean);
}

/** The export holds a zip per category; search those too. */
async function withNested<T>(archive: Archive, fn: (archives: Archive[]) => Promise<T>): Promise<T> {
  const nested: Archive[] = [];
  try {
    for (const z of archive.find(/\.zip$/i)) nested.push(await openArchive(archive.abs(z)));
    return await fn([archive, ...nested]);
  } finally {
    for (const a of nested) await a.dispose();
  }
}

const GAME_CENTER = /(^|\/)Game Center[^/]*\.json$/i;
const PURCHASES = /(^|\/)[^/]*(Purchase History|Store Transaction|Order History|Subscription History)[^/]*\.csv$/i;
const SIGN_INS = /(^|\/)[^/]*(Sign.?On|Sign.?In|Account Activity|Device Activity)[^/]*\.csv$/i;

export const applePrivacy: Connector = {
  id: 'apple-privacy',
  displayName: 'Apple privacy export',
  description: 'Game Center, purchase history and Apple ID sign-ins',
  kind: 'export',
  dbPath: 'apple-privacy/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],
  exportGuide: {
    url: 'https://privacy.apple.com/',
    steps: [
      'Sign in and choose "Request a copy of your data"',
      'Tick "Apple Media Services information", "Game Center" and "Apple ID account and device information" (and anything else you want kept)',
      'Pick the largest file size so it arrives in as few parts as possible',
      'When the email says it is ready, download every part, then otso ingest apple-privacy <each zip> (and otso ingest apple-music for play history)',
    ],
    filePatterns: ['Apple Media Services*.zip', 'Game Center*.zip', 'Apple ID*.zip', 'privacy*.zip'],
    wait: 'up to 7 days',
  },
  async ingest({ store, log }, archive) {
    return withNested(archive, async (archives) => {
      const files = (re: RegExp) => archives.flatMap((a) => a.find(re).map((f) => ({ a, f })));
      const stats: RunStats = {};
      let found = 0;
      const save = (rows: any[], label: string) => {
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
        if (rows.length) log(`${label}: ${rows.length.toLocaleString()}`);
        found++;
      };
      for (const { a, f } of files(GAME_CENTER)) save(gameCenterRows(await a.readJson(f).catch(() => null)), 'Game Center');
      for (const { a, f } of files(PURCHASES)) save(purchaseRows(parseCsv(await a.readText(f)), f), f.split('/').pop()!);
      for (const { a, f } of files(SIGN_INS)) save(signInRows(parseCsv(await a.readText(f)), f), f.split('/').pop()!);
      if (files(/Apple Music Play Activity[^/]*\.csv$/i).length) log('Apple Music play history is in here too: otso ingest apple-music <the same zip>');
      if (!found) throw new Error('Found no Game Center, purchase or sign-in files in this export.');
      return stats;
    });
  },
};
