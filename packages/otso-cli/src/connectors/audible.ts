import { createHash, createSign, randomBytes, randomUUID } from 'node:crypto';
import { EVENTS_TABLE, type TableDef } from '../core/chronicle.js';
import { getJson, HttpError } from '../core/http.js';
import { OAUTH_PORT, oauthBrowser } from '../core/oauth.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Audible library and listening time through Audible's internal API, the one
 * its phone apps use. It's undocumented and unsupported, so it may change.
 *
 * Signing in works like adding the Audible app on a new phone: you sign in to
 * Amazon in the browser, paste back the address the browser lands on, and otso
 * registers itself as a device on your Amazon account ("…'s Audible for
 * iPhone" in Amazon's device list, where you can remove it). Registration
 * returns an RSA key and token that every request is signed with; they're
 * kept in ~/.otso/config with owner-only permissions. No password is stored.
 *
 * This is a fresh implementation written from how the protocol behaves; the
 * community reference (mkb79/audible) is AGPL-licensed, so none of its code
 * is copied here.
 *
 *   events           one row per title: authors, narrators, series, purchase
 *                    date, finished or how far along
 *   audible_daily    minutes listened per day, from the stats endpoint; also
 *                    one events row per day with listening
 */

interface Market {
  domain: string;
  country: string;
  marketplaceId: string;
}

/** Amazon marketplaces Audible runs in. */
export const MARKETS: Record<string, Market> = {
  us: { domain: 'com', country: 'us', marketplaceId: 'AF2M0KC94RCEA' },
  uk: { domain: 'co.uk', country: 'uk', marketplaceId: 'A2I9A3Q2GNFNGQ' },
  ca: { domain: 'ca', country: 'ca', marketplaceId: 'A2CQZ5RBY40XE' },
  de: { domain: 'de', country: 'de', marketplaceId: 'AN7V1F1VY261K' },
  fr: { domain: 'fr', country: 'fr', marketplaceId: 'A2728XDNODOQ8T' },
  it: { domain: 'it', country: 'it', marketplaceId: 'A2N7FU2W2BU2ZC' },
  es: { domain: 'es', country: 'es', marketplaceId: 'ALMIKO4SZCSAR' },
  au: { domain: 'com.au', country: 'au', marketplaceId: 'AN7EY7DTAW63G' },
  in: { domain: 'in', country: 'in', marketplaceId: 'AJO3FBRUE6J4S' },
  jp: { domain: 'co.jp', country: 'jp', marketplaceId: 'A1QAP3MOU4173J' },
};

const DEVICE_TYPE = 'A2CZJZGLK2JJVM';
const APP_VERSION = '3.56.2';
const SOFTWARE_VERSION = '35602678';
const PAGE = 1000;
const STATS_DAYS = 30;

export const AUDIBLE_DAILY: TableDef = { name: 'audible_daily', key: 'day', columns: ['day', 'ms'] };

function market(code: string | undefined): Market {
  const m = MARKETS[(code || 'us').trim().toLowerCase()];
  if (!m) throw new Error(`Unknown Audible marketplace "${code}". Use one of: ${Object.keys(MARKETS).join(', ')}`);
  return m;
}

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The Amazon sign-in page for a new device, and the values needed to finish registering it. */
export function loginRequest(m: Market) {
  const serial = randomUUID().replace(/-/g, '').toUpperCase();
  const clientId = Buffer.from(`${serial}#${DEVICE_TYPE}`).toString('hex');
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({
    'openid.oa2.response_type': 'code',
    'openid.oa2.code_challenge_method': 'S256',
    'openid.oa2.code_challenge': challenge,
    'openid.return_to': `https://www.amazon.${m.domain}/ap/maplanding`,
    'openid.assoc_handle': `amzn_audible_ios_${m.country}`,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.mode': 'checkid_setup',
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.ns.oa2': 'http://www.amazon.com/ap/ext/oauth/2',
    'openid.ns.pape': 'http://specs.openid.net/extensions/pape/1.0',
    'openid.pape.max_auth_age': '0',
    'openid.oa2.client_id': `device:${clientId}`,
    'openid.oa2.scope': 'device_auth_access',
    marketPlaceId: m.marketplaceId,
    pageId: 'amzn_audible_ios',
    accountStatusPolicy: 'P1',
    forceMobileLayout: 'true',
  });
  return { url: `https://www.amazon.${m.domain}/ap/signin?${q}`, serial, clientId, verifier };
}

/** The authorization code from the maplanding address the browser ends on. */
export function codeFromUrl(pasted: string): string {
  let u: URL;
  try {
    u = new URL(pasted.trim());
  } catch {
    throw new Error('That is not an address. Copy the whole address from the browser after signing in (it contains /ap/maplanding).');
  }
  const code = u.searchParams.get('openid.oa2.authorization_code');
  if (!code) throw new Error('No authorization code in that address. Sign in again and copy the address of the page Amazon lands on.');
  return code;
}

/**
 * Amazon only sends the sign-in back to its own landing page, so the address
 * has to be pasted. Rather than read the terminal (which the guided TUI owns),
 * serve a small page on 127.0.0.1 with the sign-in link and a box to paste
 * the landing address into. Works the same from `otso auth` and the TUI.
 */
export async function pasteLandingUrl(loginUrl: string, opts: { port?: number; timeoutMs?: number; openBrowser?: (url: string) => Promise<unknown>; log?: (m: string) => void } = {}): Promise<string> {
  const port = opts.port ?? OAUTH_PORT;
  const token = randomUUID();
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const html = (body: string) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>otso: connect Audible</title><body style="font:16px system-ui;max-width:40em;margin:2em auto;padding:0 1em">${body}</body>`, { headers: { 'content-type': 'text/html' } });
  let settle!: { resolve: (v: string) => void; reject: (e: Error) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === '/audible' && req.method === 'GET') {
        return html(`<h1>Connect Audible</h1><p>1. <a href="${esc(loginUrl)}" target="_blank" rel="noreferrer">Sign in to Amazon</a> (opens a new tab).</p><p>2. You'll land on a blank or "page not found" Amazon page. Copy its whole address and paste it here.</p><form method="post" action="/audible"><input type="hidden" name="t" value="${token}"><textarea name="url" rows="4" style="width:100%" required></textarea><p><button>Connect</button></p></form>`);
      }
      if (u.pathname === '/audible' && req.method === 'POST') {
        const form = await req.formData();
        if (form.get('t') !== token) return html('<p>This page is out of date. Run the sign-in again.</p>');
        const pasted = String(form.get('url') ?? '').trim();
        try {
          codeFromUrl(pasted);
        } catch (err) {
          return html(`<p>${esc((err as Error).message)}</p><p><a href="/audible">Try again</a></p>`);
        }
        settle.resolve(pasted);
        return html('<p>Connected. You can close this tab.</p>');
      }
      return new Response('Not found', { status: 404 });
    },
  });
  const timer = setTimeout(() => settle.reject(new Error('Timed out waiting for the Amazon sign-in')), opts.timeoutMs ?? 15 * 60_000);
  try {
    const page = `http://127.0.0.1:${port}/audible`;
    opts.log?.(`Opening ${page} to sign in to Amazon (keep otso running)…`);
    await (opts.openBrowser ?? oauthBrowser.open)(page).catch(() => {});
    return await done;
  } finally {
    clearTimeout(timer);
    server.stop(true);
  }
}

/** How the landing address is collected; tests swap it. */
export const audibleLogin = {
  askUrl: (loginUrl: string): Promise<string> => pasteLandingUrl(loginUrl),
};

/** Sign a request the way the apps do: RSA-SHA256 over method, path, time, body and the device token. */
export function signHeaders(method: string, pathWithQuery: string, body: string, adpToken: string, privateKey: string, now = new Date()) {
  const date = now.toISOString();
  const signer = createSign('RSA-SHA256');
  signer.update(`${method}\n${pathWithQuery}\n${date}\n${body}\n${adpToken}`);
  const signature = signer.sign(privateKey, 'base64');
  return { 'x-adp-token': adpToken, 'x-adp-alg': 'SHA256withRSA:1.0', 'x-adp-signature': `${signature}:${date}` };
}

function api(creds: Record<string, string>) {
  const m = market(creds.marketplace);
  return async <T = any>(path: string): Promise<T> => {
    try {
      return await getJson<T>(`https://api.audible.${m.domain}${path}`, { headers: signHeaders('GET', path, '', creds.adpToken, creds.devicePrivateKey) });
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
        throw new Error('Audible did not accept the device sign-in (it may have been removed from your Amazon devices). Run: otso auth audible');
      }
      throw err;
    }
  };
}

const names = (list: any[] | undefined) => (list ?? []).map((x) => x?.name).filter(Boolean);

export function libraryRow(b: any) {
  const status = b.listening_status ?? {};
  const finished = !!(b.is_finished ?? status.is_finished);
  const pct = Number(b.percent_complete ?? status.percent_complete ?? 0);
  const series = (b.series ?? []).map((s: any) => (s.sequence ? `${s.title} #${s.sequence}` : s.title)).filter(Boolean);
  return {
    source_id: `audible-${b.asin}`,
    type: 'ReadAction',
    source: 'audible',
    additionalType: 'Audiobook',
    name: b.subtitle ? `${b.title}: ${b.subtitle}` : b.title,
    description: [names(b.authors).join(', '), names(b.narrators).length ? `read by ${names(b.narrators).join(', ')}` : null, series.join(', ')].filter(Boolean).join(' · '),
    text: b.merchandising_summary ? String(b.merchandising_summary).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '',
    startTime: iso(b.purchase_date ?? b.library_status?.date_added),
    endTime: finished ? iso(status.finished_at_timestamp) : null,
    actionStatus: finished ? 'finished' : pct > 0 ? 'in progress' : 'not started',
    object: {
      asin: b.asin,
      url: `https://www.audible.com/pd/${b.asin}`,
      authors: names(b.authors),
      narrators: names(b.narrators),
      series,
      minutes: b.runtime_length_min ?? null,
      percent: Math.round(pct),
      released: b.release_date ?? null,
    },
  };
}

const RESPONSE_GROUPS = 'contributors,product_attrs,product_desc,series,is_finished,percent_complete,listening_status,origin_asin';
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

export const audible: Connector = {
  id: 'audible',
  displayName: 'Audible',
  description: 'Library, progress and daily listening time (unofficial API)',
  kind: 'api',
  dbPath: 'audible/chronicle/chronicle.db',
  tables: [EVENTS_TABLE, AUDIBLE_DAILY],

  auth: {
    setupUrl: 'https://www.audible.com/',
    browserSignIn: true,
    instructions: [
      'Audible has no public API, so otso signs in the way the Audible phone app does and adds itself to your Amazon devices.',
      'Enter your marketplace (us, uk, ca, de, fr, it, es, au, in or jp). Your browser opens a page from otso with the Amazon sign-in link.',
      'A page from otso opens with the sign-in link. After signing in you land on a blank or "page not found" Amazon page: paste its whole address into the otso page.',
      'You can remove the device later under Amazon > Manage Your Content and Devices > Devices.',
    ],
    fields: [{ name: 'marketplace', label: 'Marketplace', placeholder: 'us' }],
    async verify(creds) {
      const m = market(creds.marketplace);
      creds.marketplace = m.country;
      if (!creds.adpToken || !creds.devicePrivateKey) {
        const login = loginRequest(m);
        const code = codeFromUrl(await audibleLogin.askUrl(login.url));
        const res = await getJson<any>(`https://api.amazon.${m.domain}/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requested_token_type: ['bearer', 'mac_dms', 'website_cookies', 'store_authentication_cookie'],
            cookies: { website_cookies: [], domain: `.amazon.${m.domain}` },
            registration_data: {
              domain: 'Device',
              app_version: APP_VERSION,
              device_serial: login.serial,
              device_type: DEVICE_TYPE,
              device_name: '%FIRST_NAME%%FIRST_NAME_POSSESSIVE_STRING%%DUPE_STRATEGY_1ST%Audible for iPhone',
              os_version: '15.0.0',
              software_version: SOFTWARE_VERSION,
              device_model: 'iPhone',
              app_name: 'Audible',
            },
            auth_data: {
              client_id: login.clientId,
              authorization_code: code,
              code_verifier: login.verifier,
              code_algorithm: 'SHA-256',
              client_domain: 'DeviceLegacy',
            },
            requested_extensions: ['device_info', 'customer_info'],
          }),
          retries: 1,
        });
        const ok = res?.response?.success;
        const mac = ok?.tokens?.mac_dms;
        if (!mac?.adp_token || !mac?.device_private_key) throw new Error(`Amazon did not register the device${res?.response?.error?.message ? `: ${res.response.error.message}` : ''}`);
        creds.adpToken = mac.adp_token;
        creds.devicePrivateKey = mac.device_private_key;
        creds.deviceSerial = login.serial;
        creds.customerName = ok?.extensions?.customer_info?.name ?? '';
      }
      const res = await api(creds)<any>('/1.0/library?num_results=1&response_groups=product_attrs');
      if (!Array.isArray(res?.items)) throw new Error('Audible did not return the library');
      return creds.customerName || `Audible ${m.country.toUpperCase()}`;
    },
  },

  async sync({ store, credentials, full, log }) {
    const get = api(credentials);
    const stats: RunStats = {};

    // The whole library each time: it's small, and progress changes anywhere.
    let books = 0;
    let earliest: string | null = null;
    for (let page = 1; ; page++) {
      const res = await get<any>(`/1.0/library?num_results=${PAGE}&page=${page}&response_groups=${RESPONSE_GROUPS}&sort_by=-PurchaseDate`);
      const items: any[] = res?.items ?? [];
      const rows = items.filter((b) => b?.asin).map(libraryRow);
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
      for (const r of rows) if (r.startTime && (!earliest || r.startTime < earliest)) earliest = r.startTime;
      books += rows.length;
      if (items.length < PAGE) break;
    }

    // Daily listening, 30 days per request, from the last day stored (or the first purchase).
    const today = new Date().toISOString().slice(0, 10);
    const last = full ? null : store.getState('last_day');
    let from = last ? addDays(last, -2) : (earliest ?? `${today.slice(0, 4)}-01-01`).slice(0, 10);
    let days = 0;
    for (; from <= today; from = addDays(from, STATS_DAYS)) {
      const p = new URLSearchParams({
        daily_listening_interval_duration: String(STATS_DAYS),
        daily_listening_interval_start_date: from,
        response_groups: 'total_listening_stats',
        store: 'Audible',
      });
      const res = await get<any>(`/1.0/stats/aggregates?${p}`);
      const rows = (res?.aggregated_daily_listening_stats ?? [])
        .map((d: any) => ({ day: String(d.interval_identifier ?? '').slice(0, 10), ms: Number(d.aggregated_sum) || 0 }))
        .filter((d: any) => /^\d{4}-\d{2}-\d{2}$/.test(d.day) && d.ms > 0);
      addStats(stats, 'audible_daily', store.upsert(AUDIBLE_DAILY, rows));
      addStats(
        stats,
        'events',
        store.upsert(
          EVENTS_TABLE,
          rows.map((d: any) => ({
            source_id: `audible-day-${d.day}`,
            type: 'ListenAction',
            source: 'audible',
            additionalType: 'Listening',
            name: `Listened to Audible for ${Math.round(d.ms / 60000)} min`,
            startTime: `${d.day}T12:00:00Z`,
            object: { day: d.day, minutes: Math.round(d.ms / 60000) },
          }))
        )
      );
      days += rows.length;
    }
    store.setState('last_day', today);
    log(`${books.toLocaleString()} titles, ${days.toLocaleString()} days with listening`);
    return stats;
  },
};
