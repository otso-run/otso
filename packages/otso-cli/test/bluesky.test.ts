import { afterEach, expect, test } from 'bun:test';
import { authenticate, runSync } from '../src/core/runner.js';
import { runTomlQueries, sandbox } from './helpers.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const DID = 'did:plc:me';
const PDS = 'https://pds.example';
const rec = (collection: string, key: string, value: Record<string, unknown>) => ({ uri: `at://${DID}/${collection}/${key}`, value });

test('bluesky: posts, replies, reposts, likes and bookmarks; stops at the first page with nothing new', async () => {
  const { sources } = sandbox();
  const theirs = 'at://did:plc:friend/app.bsky.feed.post/p9';
  const collections: Record<string, any[]> = {
    'app.bsky.feed.post': [
      rec('app.bsky.feed.post', 'p2', { text: 'a reply', createdAt: '2024-01-04T00:00:00Z', reply: { parent: { uri: theirs } } }),
      rec('app.bsky.feed.post', 'p1', { text: 'hello #otso', createdAt: '2024-01-03T18:40:00Z', facets: [{ features: [{ tag: 'otso' }] }] }),
    ],
    'app.bsky.feed.repost': [rec('app.bsky.feed.repost', 'r1', { subject: { uri: theirs }, createdAt: '2024-01-05T00:00:00Z' })],
    'app.bsky.feed.like': [rec('app.bsky.feed.like', 'l1', { subject: { uri: theirs }, createdAt: '2024-01-06T00:00:00Z' })],
  };
  const calls: string[] = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    calls.push(url.toString());
    const p = url.pathname;
    if (p.endsWith('resolveHandle')) return Response.json({ did: DID });
    if (url.hostname === 'plc.directory') return Response.json({ alsoKnownAs: ['at://me.example'], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] });
    if (p.endsWith('createSession')) {
      const body = JSON.parse(init.body);
      return body.password === 'app-pw' ? Response.json({ accessJwt: 'jwt', handle: 'me.example' }) : new Response('{}', { status: 401 });
    }
    if (p.endsWith('listRecords')) return Response.json({ records: collections[url.searchParams.get('collection')!] ?? [] });
    if (p.endsWith('getPosts')) return Response.json({ posts: [{ uri: theirs, author: { handle: 'friend.example' }, record: { text: 'their post', embed: { images: [{ alt: 'a dog' }] } } }] });
    if (p.endsWith('getBookmarks')) {
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer jwt');
      return Response.json({ bookmarks: [{ createdAt: '2024-01-07T00:00:00Z', subject: { uri: theirs }, item: { uri: theirs, author: { handle: 'friend.example' }, record: { text: 'their post' } } }] });
    }
    return new Response('not mocked', { status: 404 });
  }) as typeof fetch;

  await expect(authenticate('bluesky', { handle: '@me.example', appPassword: 'wrong' })).rejects.toThrow(/app password/);
  expect(await authenticate('bluesky', { handle: '@me.example', appPassword: 'app-pw' })).toBe('@me.example');
  await runSync('bluesky');

  const rows = runTomlQueries('bluesky', sources);
  expect(rows.map((r: any) => r.title).sort()).toEqual(['a reply', 'hello #otso', 'their post', 'their post', 'their post']);
  const squash = (t: string) => t.replace(/\s+/g, ' ');
  const hello = rows.find((r: any) => r.title === 'hello #otso');
  expect(squash(hello.content)).toBe('hello #otso #otso me.example');
  expect(hello).toMatchObject({
    occurred_at: '2024-01-03T18:40:00Z',
    url: 'https://bsky.app/profile/did:plc:me/post/p1',
  });
  expect(squash(rows.find((r: any) => r.external_id === 'like-l1').content)).toBe('their post a dog friend.example');

  // Nothing new: one listRecords call per collection, no getPosts.
  calls.length = 0;
  await runSync('bluesky');
  expect(calls.filter((c) => c.includes('listRecords'))).toHaveLength(3);
  expect(calls.some((c) => c.includes('getPosts'))).toBe(false);
});
