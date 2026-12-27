import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { likeRow } from '../src/connectors/tumblr-likes.js';
import { loadCredentials, saveCredentials } from '../src/core/credentials.js';
import { oauthBrowser } from '../src/core/oauth.js';
import { authenticate, runSync } from '../src/core/runner.js';
import { runTomlQueries, sandbox } from './helpers.js';

// Every value here is made up; none of it comes from a real account.
const realFetch = globalThis.fetch;
const realOpen = oauthBrowser.open;
afterEach(() => {
  globalThis.fetch = realFetch;
  oauthBrowser.open = realOpen;
});

const post = (id: number, liked: number, extra: object = {}) => ({
  id,
  id_string: String(id),
  blog_name: 'paperboats',
  post_url: `https://paperboats.tumblr.com/post/${id}`,
  timestamp: liked - 1000,
  liked_timestamp: liked,
  tags: ['boats'],
  content: [{ type: 'text', text: `Boat ${id}` }],
  trail: [],
  ...extra,
});

/** A pretend Tumblr: likes newest first, strictly before `before`, 20 a page. */
function fakeTumblr(likes: any[]) {
  const t = {
    likes,
    calls: [] as (string | null)[],
    images: [] as string[],
    tokenBodies: [] as URLSearchParams[],
    /** Requests for likes allowed before a 429. */
    budget: Infinity,
    expireOnce: false,
    n: 0,
  };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname.endsWith('.media.tumblr.com')) {
      t.images.push(url.pathname);
      expect(init.headers.Authorization).toBeUndefined();
      expect(init.headers.Accept).not.toContain('html');
      return new Response(`bytes of ${url.pathname}`, { headers: { 'content-type': 'image/jpeg' } });
    }
    expect(url.origin).toBe('https://api.tumblr.com');
    if (url.pathname === '/v2/oauth2/token') {
      const body = new URLSearchParams(String(init.body));
      t.tokenBodies.push(body);
      if (body.get('grant_type') === 'refresh_token' && body.get('refresh_token') !== `rt-${t.n}`) return Response.json({}, { status: 401 });
      t.n++;
      return Response.json({ access_token: `at-${t.n}`, refresh_token: `rt-${t.n}`, expires_in: 2520 });
    }
    if (init.headers.Authorization !== `Bearer at-${t.n}`) return Response.json({}, { status: 401 });
    if (url.pathname === '/v2/user/info') return Response.json({ response: { user: { name: 'example-blog' } } });
    expect(url.pathname).toBe('/v2/user/likes');
    expect(url.searchParams.get('npf')).toBe('true');
    if (t.budget-- <= 0) return Response.json({}, { status: 429 });
    if (t.expireOnce) {
      t.expireOnce = false;
      return Response.json({}, { status: 401 });
    }
    const before = url.searchParams.get('before');
    t.calls.push(before);
    const page = t.likes
      .filter((p) => !before || p.liked_timestamp < Number(before))
      .sort((a, b) => b.liked_timestamp - a.liked_timestamp)
      .slice(0, 20);
    return Response.json({ response: { liked_posts: page.filter((p) => !p.gone), liked_count: t.likes.length, _links: page.length ? { next: { query_params: { before: String(page.at(-1).liked_timestamp) } } } : undefined } });
  }) as typeof fetch;
  return t;
}

let sources: string;
beforeEach(() => {
  ({ sources } = sandbox());
});
const signedIn = () => saveCredentials('tumblr', { clientId: 'key', clientSecret: 'secret', refreshToken: 'rt-0' });
const storedIds = () => runTomlQueries('tumblr', sources).map((r: any) => Number(r.external_id.replace('like-', ''))).sort((a: number, b: number) => a - b);
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const T = 1_700_000_000;

describe('tumblr likes', () => {
  test('signs in through the browser with read-only access', async () => {
    const t = fakeTumblr([]);
    oauthBrowser.open = async (consent: string) => {
      const u = new URL(consent);
      expect(u.origin + u.pathname).toBe('https://www.tumblr.com/oauth2/authorize');
      expect(u.searchParams.get('scope')).toBe('basic offline_access');
      expect(u.searchParams.get('redirect_uri')).toBe('https://www.otso.run/app/callback/');
      // The otso.run page sends the browser on to this computer.
      await realFetch(`http://127.0.0.1:8765/callback?code=c0de&state=${u.searchParams.get('state')}`);
    };
    expect(await authenticate('tumblr', { clientId: 'key', clientSecret: 'secret' })).toBe('example-blog');
    expect(t.tokenBodies[0].get('grant_type')).toBe('authorization_code');
    expect(t.tokenBodies[0].get('redirect_uri')).toBe('https://www.otso.run/app/callback/');
    expect((await loadCredentials('tumblr'))?.refreshToken).toBe('rt-1');
  });

  test('reads every like, then only new ones, and keeps the rotated refresh token', async () => {
    await signedIn();
    const t = fakeTumblr(range(1, 50).map((i) => post(i, T + i * 60)));
    expect((await runSync('tumblr')).stats.events.inserted).toBe(50);
    expect(storedIds()).toEqual(range(1, 50));
    expect((await loadCredentials('tumblr'))?.refreshToken).toBe('rt-1');

    t.likes = [...t.likes, ...range(51, 53).map((i) => post(i, T + i * 60))];
    t.calls.length = 0;
    expect((await runSync('tumblr')).stats.events.inserted).toBe(3);
    expect(t.calls).toEqual([null]);
    // Taken back or deleted: the archive keeps it, even on a full sync.
    t.likes = t.likes.filter((p) => p.id !== 7);
    await runSync('tumblr', { full: true });
    expect(storedIds()).toEqual(range(1, 53));
  });

  test('keeps likes made in the same second across a page break, and reads past an emptied page', async () => {
    await signedIn();
    const likes = range(1, 70).map((i) => post(i, T + i * 60));
    for (const p of likes.slice(48, 52)) p.liked_timestamp = T + 50 * 60;
    for (const p of likes.slice(10, 40)) (p as any).gone = true;
    const t = fakeTumblr(likes);
    const logs: string[] = [];
    await runSync('tumblr', { log: (m) => logs.push(m) });
    expect(storedIds()).toEqual([...range(1, 10), ...range(41, 70)]);
    expect(logs.join('\n')).toContain("Tumblr counts 70 likes, but Otso has 40: Tumblr didn't return the other 30.");

    // Nothing to say once the counts agree.
    t.likes = likes.filter((p) => !(p as any).gone);
    logs.length = 0;
    await runSync('tumblr', { log: (m) => logs.push(m) });
    expect(logs.join('\n')).not.toContain('Tumblr counts');
  });

  test('stops at the request limit and carries on next time, new likes first', async () => {
    await signedIn();
    const t = fakeTumblr(range(1, 200).map((i) => post(i, T + i * 60)));
    t.budget = 3;
    const logs: string[] = [];
    await runSync('tumblr', { log: (m) => logs.push(m) });
    expect(logs.join('\n')).toContain('request limit');
    expect(logs.join('\n')).not.toContain('Tumblr counts');
    const first = storedIds();
    expect(first.length).toBeGreaterThan(50);
    expect(first.length).toBeLessThan(61);

    // Enough new likes that the second sync is cut short as well.
    t.likes = [...t.likes, ...range(201, 260).map((i) => post(i, T + i * 60))];
    t.budget = 2;
    await runSync('tumblr');
    expect(storedIds()).toContain(260);
    t.budget = Infinity;
    await runSync('tumblr');
    expect(storedIds()).toEqual(range(1, 260));
    t.calls.length = 0;
    await runSync('tumblr');
    expect(t.calls).toEqual([null]);
  });

  test('says so when the limit is already used up, and when the sign-in has lapsed', async () => {
    await signedIn();
    const t = fakeTumblr([post(1, T)]);
    t.budget = 0;
    await expect(runSync('tumblr')).rejects.toThrow('request limit');
    await saveCredentials('tumblr', { clientId: 'key', clientSecret: 'secret', refreshToken: 'stale' });
    await expect(runSync('tumblr')).rejects.toThrow('otso auth tumblr');
  });

  test('renews an access token that expires partway', async () => {
    await signedIn();
    const t = fakeTumblr([post(1, T)]);
    t.expireOnce = true;
    await runSync('tumblr');
    expect(storedIds()).toEqual([1]);
    expect((await loadCredentials('tumblr'))?.refreshToken).toBe('rt-2');
  });

  test('a liked reblog keeps the original author, everyone’s text, alt text and media', async () => {
    await signedIn();
    fakeTumblr([
      post(9, T, {
        source_url: 'https://example.com/ponds',
        content: [{ type: 'text', text: 'so good' }],
        trail: [
          {
            blog: { name: 'pondlife' },
            content: [
              { type: 'image', alt_text: 'A heron by a pond', media: [{ url: 'https://media.example.com/big.jpg' }, { url: 'https://media.example.com/small.jpg' }] },
              { type: 'link', url: 'https://example.com/a', title: 'On herons' },
            ],
          },
        ],
      }),
    ]);
    await runSync('tumblr');
    const [row] = runTomlQueries('tumblr', sources);
    expect(row).toMatchObject({ external_id: 'like-9', title: 'A heron by a pond', url: 'https://paperboats.tumblr.com/post/9', occurred_at: '2023-11-14T22:13:20Z' });
    for (const s of ['On herons', 'so good', '#boats', 'https://example.com/ponds', 'pondlife', 'paperboats']) expect(row.content).toContain(s);
  });

  test('downloads the images in liked posts once, also when nothing new was liked', async () => {
    await signedIn();
    const image = (name: string) => ({ type: 'image', media: [{ url: `https://64.media.tumblr.com/${name}` }] });
    const t = fakeTumblr([
      post(1, T, { content: [image('a.jpg')], trail: [{ blog: { name: 'pondlife' }, content: [image('b.jpg')] }] }),
      post(2, T + 60, {
        content: [
          { type: 'video', media: { url: 'https://va.media.tumblr.com/v.mp4' } },
          { type: 'video', url: 'https://video.example/watch' },
          { type: 'image', media: [{ url: 'https://elsewhere.example/c.jpg' }] },
        ],
      }),
    ]);
    await runSync('tumblr');
    expect(t.images.sort()).toEqual(['/a.jpg', '/b.jpg']);
    const dir = join(sources, 'tumblr', 'images');
    const files = readdirSync(dir);
    expect(files.every((f) => /^like-1-[0-9a-f]{16}\.jpg$/.test(f))).toBe(true);
    expect(files.map((f) => readFileSync(join(dir, f), 'utf8')).sort()).toEqual(['bytes of /a.jpg', 'bytes of /b.jpg']);

    // Likes stored before images were kept, or lost since.
    rmSync(dir, { recursive: true });
    t.images.length = 0;
    await runSync('tumblr');
    expect(t.images).toHaveLength(2);
    await runSync('tumblr');
    expect(t.images).toHaveLength(2);
  });

  test('titles a post without words by its kind and blog', () => {
    const row = likeRow(post(3, T, { content: [{ type: 'image', media: [{ url: 'https://media.example.com/3.jpg' }] }] }));
    expect(row.object).toMatchObject({ name: 'Image post by paperboats', kind: 'image', media: ['https://media.example.com/3.jpg'] });
    expect(likeRow(post(4, T, { blog_name: undefined, content: [], trail: [{ broken_blog_name: 'gone-blog', content: [] }] })).object.author).toBe('gone-blog');
  });
});
