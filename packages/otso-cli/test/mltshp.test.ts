import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHmac } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { macHeader, mltshpRetry } from '../src/connectors/mltshp.js';
import { loadCredentials, saveCredentials } from '../src/core/credentials.js';
import { oauthBrowser } from '../src/core/oauth.js';
import { authenticate, runSync } from '../src/core/runner.js';
import { runTomlQueries, sandbox } from './helpers.js';

// Every value here is made up; none of it comes from a real account.
const realFetch = globalThis.fetch;
const realOpen = oauthBrowser.open;
const realDelay = mltshpRetry.delayMs;
afterEach(() => {
  globalThis.fetch = realFetch;
  oauthBrowser.open = realOpen;
  mltshpRetry.delayMs = realDelay;
});

const file = (n: number, user = 'paperboats', extra: object = {}) => ({
  sharekey: `K${n}`,
  pivot_id: `p${n}`,
  name: `boat-${n}.png`,
  title: `Boat ${n}`,
  description: 'Folded',
  user: { id: 1, name: user },
  posted_at: new Date(Date.UTC(2024, 0, 1, 0, n)).toISOString().replace('.000', ''),
  permalink_page: `https://mltshp.com/p/K${n}`,
  original_image_url: `https://mltshp.com/r/K${n}`,
  nsfw: false,
  ...extra,
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** A pretend MLTSHP that checks every signature; lists are newest first, 10 a page. */
function fakeMltshp() {
  const t = {
    lists: { '/api/shakes/1': [], '/api/shakes/2': [], '/api/favorites': [] } as Record<string, any[]>,
    calls: [] as string[],
    nonces: new Set<string>(),
    tokenBody: undefined as URLSearchParams | undefined,
    /** Pages of files allowed before the limit. */
    budget: Infinity,
    images: [] as string[],
    /** Statuses for images by share key; 200 for the rest. */
    imageStatus: {} as Record<string, number>,
    /** Statuses to answer with before anything else. */
    failures: [] as number[],
  };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    expect(url.origin).toBe('https://mltshp.com');
    if (url.pathname === '/api/token') {
      t.tokenBody = new URLSearchParams(String(init.body));
      return Response.json({ access_token: 'tok', secret: 'shh', token_type: 'mac', algorithm: 'hmac-sha-1' });
    }
    if (url.pathname.startsWith('/r/')) {
      const key = url.pathname.slice(3);
      t.images.push(key);
      // Images are public; the sign-in stays with the API.
      expect(init.headers.Authorization).toBeUndefined();
      return new Response(`bytes of ${key}`, { status: t.imageStatus[key] ?? 200, headers: { 'content-type': 'image/png' } });
    }
    const m = /^MAC token="(.*?)", timestamp="(\d+)", nonce="(\w{10,35})", signature="(.*)"$/.exec(init.headers.Authorization);
    const good = m && createHmac('sha1', 'shh').update(`${m[1]}\n${m[2]}\n${m[3]}\nGET\nmltshp.com\n80\n${url.pathname}\n`).digest('base64');
    if (!m || m[1] !== 'tok' || m[4] !== good || t.nonces.has(m[3])) return new Response('', { status: 401 });
    t.nonces.add(m[3]);
    t.calls.push(url.pathname);
    const failure = t.failures.shift();
    if (failure) return new Response('', { status: failure });
    if (url.pathname === '/api/user') return Response.json({ id: 1, name: 'paperboats' });
    if (url.pathname === '/api/shakes') {
      return Response.json({ shakes: [{ id: 1, name: 'paperboats', type: 'user' }, { id: 2, name: 'Pond Club', type: 'group' }] });
    }
    if (t.budget-- <= 0) return new Response('', { status: 400, headers: { 'X-RateLimit-Remaining': '0' } });
    const [path, before] = url.pathname.split('/before/');
    const files = [...t.lists[path]].reverse();
    const start = before ? files.findIndex((f) => f.pivot_id === before) + 1 : 0;
    return Response.json({ [path === '/api/favorites' ? 'favorites' : 'sharedfiles']: files.slice(start, start + 10) });
  }) as typeof fetch;
  return t;
}

let sources: string;
beforeEach(() => {
  ({ sources } = sandbox());
  mltshpRetry.delayMs = 0;
});
const signedIn = () => saveCredentials('mltshp', { clientId: 'key', clientSecret: 'secret', accessToken: 'tok', tokenSecret: 'shh' });
const rows = () => runTomlQueries('mltshp', sources) as any[];
const stored = (kind: string) =>
  rows().map((r) => r.external_id as string).filter((id) => id.startsWith(`${kind}-K`)).map((id) => Number(id.slice(kind.length + 2))).sort((a, b) => a - b);

describe('mltshp', () => {
  test('signs a request the way the API docs describe', () => {
    const signature = createHmac('sha1', 's').update('t\n1700000000\nabcdefghij\nGET\nmltshp.com\n80\n/api/user\n').digest('base64');
    expect(macHeader('t', 's', '/api/user', 1700000000, 'abcdefghij')).toBe(
      `MAC token="t", timestamp="1700000000", nonce="abcdefghij", signature="${signature}"`,
    );
  });

  for (const returnsState of [true, false]) {
    test(`signs in through the browser, ${returnsState ? 'with' : 'without'} the state coming back`, async () => {
      const t = fakeMltshp();
      oauthBrowser.open = async (consent: string) => {
        const u = new URL(consent);
        expect(u.origin + u.pathname).toBe('https://mltshp.com/api/authorize');
        expect(u.searchParams.get('redirect_uri')).toBe('https://www.otso.run/app/callback/');
        const wrong = await realFetch('http://127.0.0.1:8765/callback?code=bad&state=other');
        expect(await wrong.text()).toContain('out of date');
        await realFetch(`http://127.0.0.1:8765/callback?code=c0de${returnsState ? `&state=${u.searchParams.get('state')}` : ''}`);
      };
      expect(await authenticate('mltshp', { clientId: 'key', clientSecret: 'secret' })).toBe('paperboats');
      expect(t.tokenBody!.get('code')).toBe('c0de');
      expect(t.tokenBody!.get('redirect_uri')).toBe('https://www.otso.run/app/callback/');
      expect(await loadCredentials('mltshp')).toMatchObject({ accessToken: 'tok', tokenSecret: 'shh', account: 'paperboats' });
    });
  }

  test('reads your posts from every shake and your likes, then only what is new', async () => {
    await signedIn();
    const t = fakeMltshp();
    t.lists['/api/shakes/1'] = range(1, 25).map((n) => file(n));
    t.lists['/api/shakes/2'] = range(101, 130).map((n) => file(n, n === 105 ? 'paperboats' : 'pondlife'));
    t.lists['/api/favorites'] = range(201, 212).map((n) => file(n, 'pondlife'));
    expect((await runSync('mltshp')).stats.events.inserted).toBe(38);
    expect(stored('post')).toEqual([...range(1, 25), 105]);
    expect(stored('like')).toEqual(range(201, 212));
    const post = rows().find((r) => r.external_id === 'post-K105');
    expect(post).toMatchObject({ title: 'Boat 105', url: 'https://mltshp.com/p/K105', occurred_at: '2024-01-01T01:45:00Z' });
    expect(post.content).toContain('Pond Club');
    expect(rows().every((r) => r.visibility === undefined)).toBe(true);

    t.lists['/api/shakes/1'].push(file(26));
    t.lists['/api/favorites'].push(...range(213, 235).map((n) => file(n, 'pondlife')));
    t.calls.length = 0;
    expect((await runSync('mltshp')).stats.events.inserted).toBe(24);
    expect(stored('like')).toEqual(range(201, 235));
    // Each list is read only until it reaches what was there last time, also a
    // group shake whose newest files are all someone else's.
    const pages = (path: string) => t.calls.filter((c) => c === path || c.startsWith(`${path}/`)).length;
    expect([pages('/api/favorites'), pages('/api/shakes/1'), pages('/api/shakes/2')]).toEqual([3, 1, 1]);

    // Deleted there, kept here.
    t.lists['/api/shakes/1'].splice(3, 1);
    await runSync('mltshp', { full: true });
    expect(stored('post')).toContain(4);
  });

  test('downloads images once, also for posts stored before', async () => {
    await signedIn();
    const t = fakeMltshp();
    t.lists['/api/shakes/1'] = [file(1), file(2), file(3), file(4, 'paperboats', { original_image_url: undefined, url: 'https://video.example/4' }), file(6, 'paperboats', { sharekey: '../K6' })];
    t.lists['/api/favorites'] = [file(1), file(5, 'pondlife')];
    t.imageStatus = { K2: 404, K3: 409 };
    const logs: string[] = [];
    await runSync('mltshp', { log: (m) => logs.push(m) });
    const dir = join(sources, 'mltshp', 'images');
    expect(readdirSync(dir).sort()).toEqual(['K1.png', 'K5.png']);
    expect(readFileSync(join(dir, 'K1.png'), 'utf8')).toBe('bytes of K1');
    expect(logs.join('\n')).toContain('1 image no longer available');
    expect(logs.join('\n')).toContain('1 image could not be downloaded');

    // The missing one waits for a full sync; the other failure is tried again.
    t.images.length = 0;
    await runSync('mltshp');
    expect(t.images).toEqual(['K3']);
    t.images.length = 0;
    t.imageStatus = {};
    writeFileSync(join(dir, 'K3.png'), 'here');
    await runSync('mltshp', { full: true });
    expect(t.images).toEqual(['K2']);
    expect(readdirSync(dir).sort()).toEqual(['K1.png', 'K2.png', 'K3.png', 'K5.png']);
    // K3's file was there without a row, as a stopped sync leaves it.
    const db = new Database(join(sources, 'mltshp', 'chronicle', 'chronicle.db'), { readonly: true });
    expect(db.query('SELECT id, path, size, error FROM images ORDER BY id').all()).toEqual(
      ['K1', 'K2', 'K3', 'K5'].map((id) => ({ id, path: `images/${id}.png`, size: id === 'K3' ? '4' : '11', error: null })),
    );
    db.close();
  });

  test('carries on after the request limit, with new files in between', async () => {
    await signedIn();
    const t = fakeMltshp();
    t.lists['/api/shakes/1'] = range(1, 45).map((n) => file(n));
    t.budget = 2;
    const logs: string[] = [];
    await runSync('mltshp', { log: (m) => logs.push(m) });
    expect(logs.join('\n')).toContain('request limit');
    expect(stored('post')).toEqual(range(26, 45));
    t.lists['/api/shakes/1'].push(...range(46, 60).map((n) => file(n)));
    t.budget = Infinity;
    await runSync('mltshp');
    expect(stored('post')).toEqual(range(1, 60));

    // Later syncs keep what they got to as well, and newer files don't hide the rest.
    t.lists['/api/shakes/1'].push(...range(61, 94).map((n) => file(n)));
    t.budget = 2;
    await runSync('mltshp');
    expect(stored('post')).toEqual([...range(1, 60), ...range(75, 94)]);
    t.lists['/api/shakes/1'].push(...range(95, 110).map((n) => file(n)));
    t.budget = 1;
    await runSync('mltshp');
    t.budget = Infinity;
    await runSync('mltshp');
    expect(stored('post')).toEqual(range(1, 110));

    t.budget = 0;
    await expect(runSync('mltshp')).rejects.toThrow('request limit');
  });

  test('signs again when it retries, and says when the sign-in is no longer accepted', async () => {
    await signedIn();
    const t = fakeMltshp();
    t.lists['/api/shakes/1'] = [file(1)];
    t.failures = [502, 503];
    await runSync('mltshp');
    expect(stored('post')).toEqual([1]);
    // A 400 that isn't the limit is an error.
    t.failures = [400];
    await expect(runSync('mltshp')).rejects.toThrow('HTTP 400');
    await saveCredentials('mltshp', { clientId: 'key', clientSecret: 'secret', accessToken: 'old', tokenSecret: 'shh' });
    await expect(runSync('mltshp')).rejects.toThrow('otso auth mltshp');
  });
});
