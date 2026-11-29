import { afterEach, describe, expect, test } from 'bun:test';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { audibleLogin, codeFromUrl, loginRequest, MARKETS, pasteLandingUrl, signHeaders } from '../src/connectors/audible.js';
import { identityCookie } from '../src/connectors/bandcamp.js';
import { loadCredentials } from '../src/core/credentials.js';
import { authenticate, runSync } from '../src/core/runner.js';
import { mockFetch, runTomlQueries, sandbox } from './helpers.js';

// Synthetic accounts, cookies, keys and items only.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('bandcamp', () => {
  test('cookie forms', () => {
    expect(identityCookie('abc%09def')).toBe('abc%09def');
    expect(identityCookie('identity=abc')).toBe('abc');
    expect(identityCookie('session=1; identity=xyz; js_logged_in=1')).toBe('xyz');
  });

  test('collection and wishlist, newest first, stopping at items already stored', async () => {
    const { sources } = sandbox();
    let collection = [{ tralbum_type: 'a', tralbum_id: 1, item_type: 'album', item_title: 'Quiet Hours', band_name: 'Example Band', item_url: 'https://exampleband.bandcamp.com/album/quiet-hours', purchased: '27 Oct 2023 18:22:35 GMT' }];
    const cookies: string[] = [];
    const calls = mockFetch([
      { match: /collection_summary/, respond: (_u, init) => (cookies.push((init?.headers as any).Cookie), { body: { fan_id: 42, collection_summary: { username: 'listener' } } }) },
      { match: /collection_items/, respond: (_u, init) => (cookies.push((init?.headers as any).Cookie), { body: { items: collection, more_available: false, last_token: 'x' } }) },
      { match: /wishlist_items/, respond: () => ({ body: { items: [{ tralbum_type: 't', tralbum_id: 9, item_type: 'track', item_title: 'Someday', band_name: 'Other Act', added: '01 Jan 2024 00:00:00 GMT' }], more_available: false } }) },
    ]);
    expect(await authenticate('bandcamp', { identity: 'identity=s3cret' })).toBe('listener');
    expect((await loadCredentials('bandcamp'))?.identity).toBe('s3cret');
    await runSync('bandcamp');
    expect(cookies.every((c) => c === 'identity=s3cret')).toBe(true);
    expect(calls.every((c) => new URL(c).host === 'bandcamp.com')).toBe(true);
    const rows = runTomlQueries('bandcamp', sources);
    expect(rows.map((r: any) => r.title).sort()).toEqual(['Quiet Hours by Example Band', 'Someday by Other Act']);
    expect(rows.find((r: any) => r.title.startsWith('Quiet')).occurred_at).toBe('2023-10-27T18:22:35Z');

    collection = [{ ...collection[0], tralbum_id: 2, item_title: 'Newer' }, collection[0]];
    const run = await runSync('bandcamp');
    expect(run.stats.events.inserted).toBe(1);
  });
});

describe('audible', () => {
  test('device sign-in request and pasted address', () => {
    const r = loginRequest(MARKETS.us);
    const u = new URL(r.url);
    expect(u.host).toBe('www.amazon.com');
    expect(u.searchParams.get('openid.oa2.client_id')).toBe(`device:${r.clientId}`);
    expect(Buffer.from(r.clientId, 'hex').toString()).toBe(`${r.serial}#A2CZJZGLK2JJVM`);
    expect(u.searchParams.get('openid.oa2.code_challenge_method')).toBe('S256');
    expect(codeFromUrl('https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANcode&x=1')).toBe('ANcode');
    expect(() => codeFromUrl('https://www.amazon.com/ap/maplanding')).toThrow(/No authorization code/);
  });

  test('the landing address is pasted into a local page, not the terminal', async () => {
    globalThis.fetch = realFetch;
    const got = await pasteLandingUrl('https://www.amazon.com/ap/signin?x=1', {
      port: 18765,
      openBrowser: async (page) => {
        const html = await (await fetch(page)).text();
        expect(html).toContain('https://www.amazon.com/ap/signin?x=1');
        const t = html.match(/name="t" value="([^"]+)"/)![1];
        const post = (url: string) => fetch(page, { method: 'POST', body: new URLSearchParams({ t, url }) }).then((r) => r.text());
        expect(await post('https://www.amazon.com/ap/maplanding')).toContain('No authorization code');
        expect(await post('https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANpasted')).toContain('Connected');
      },
    });
    expect(codeFromUrl(got)).toBe('ANpasted');
  });

  test('requests are signed over method, path, time, body and token', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const now = new Date('2024-01-01T00:00:00Z');
    const h = signHeaders('GET', '/1.0/library?num_results=1', '', 'adp-token', privateKey, now);
    const [sig, date] = [h['x-adp-signature'].slice(0, h['x-adp-signature'].lastIndexOf(':2024')), h['x-adp-signature'].slice(h['x-adp-signature'].lastIndexOf(':2024') + 1)];
    expect(date).toBe('2024-01-01T00:00:00.000Z');
    const v = createVerify('RSA-SHA256');
    v.update(`GET\n/1.0/library?num_results=1\n${date}\n\nadp-token`);
    expect(v.verify(publicKey, sig, 'base64')).toBe(true);
  });

  test('registers once, then reads the library and daily listening with signed requests', async () => {
    const { sources } = sandbox();
    const { oauthBrowser } = await import('../src/core/oauth.js');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const realOpen = oauthBrowser.open;
    const realAsk = audibleLogin.askUrl;
    oauthBrowser.open = async () => {};
    audibleLogin.askUrl = async () => 'https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=ANcode';
    let registerBody: any = null;
    const signed: boolean[] = [];
    mockFetch([
      {
        match: /api\.amazon\.com\/auth\/register/,
        respond: (_u, init) => {
          registerBody = JSON.parse(String(init?.body));
          return { body: { response: { success: { tokens: { mac_dms: { adp_token: 'adp', device_private_key: privateKey } }, extensions: { customer_info: { name: 'Test Listener' } } } } } };
        },
      },
      {
        match: /api\.audible\.com\/1\.0\/library/,
        respond: (_u, init) => (
          signed.push(!!(init?.headers as any)['x-adp-signature']),
          {
            body: {
              items: [
                { asin: 'B000TEST01', title: 'A Long Story', authors: [{ name: 'Pat Author' }], narrators: [{ name: 'Nat Reader' }], series: [{ title: 'Saga', sequence: '2' }], purchase_date: '2022-03-04T05:06:07Z', is_finished: true, listening_status: { finished_at_timestamp: '2022-04-01T00:00:00Z' }, runtime_length_min: 600 },
                { asin: 'B000TEST02', title: 'Unstarted', authors: [{ name: 'Pat Author' }], purchase_date: '2023-01-01T00:00:00Z', percent_complete: 0 },
              ],
            },
          }
        ),
      },
      {
        match: /stats\/aggregates/,
        respond: (u) => ({ body: { aggregated_daily_listening_stats: u.searchParams.get('daily_listening_interval_start_date') === '2022-03-04' ? [{ interval_identifier: '2022-03-05', aggregated_sum: 1_800_000 }, { interval_identifier: '2022-03-06', aggregated_sum: 0 }] : [] } }),
      },
    ]);
    try {
      expect(await authenticate('audible', { marketplace: 'US' })).toBe('Test Listener');
    } finally {
      oauthBrowser.open = realOpen;
      audibleLogin.askUrl = realAsk;
    }
    expect(registerBody.auth_data.authorization_code).toBe('ANcode');
    expect(registerBody.auth_data.code_verifier).toHaveLength(43);
    const saved = await loadCredentials('audible');
    expect(saved).toMatchObject({ marketplace: 'us', adpToken: 'adp' });

    const run = await runSync('audible');
    expect(run.stats.audible_daily.inserted).toBe(1);
    expect(signed.every(Boolean)).toBe(true);
    const rows = runTomlQueries('audible', sources);
    const book = rows.find((r: any) => r.external_id === 'audible-B000TEST01');
    expect(book.title).toBe('A Long Story');
    expect(book.content).toBe('Pat Author · read by Nat Reader · Saga #2\nfinished');
    expect(rows.find((r: any) => r.external_id === 'audible-day-2022-03-05').title).toBe('Listened to Audible for 30 min');
  });
});
