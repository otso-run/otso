import * as runner from 'bun:test';
import { SYNDICATION_TARGETS, SYNDICATORS, createKit, memoryPlatform, type SentPart } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { blueskySyndicator, sendToBluesky } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, blueskySyndicator);

const account = { service: 'https://bsky.social', identifier: 'someone.example.com', password: 'app-password' };
const post = { url: 'https://source.example/post', text: 'Hello', published: '2026-11-06T00:00:00Z', idempotencyKey: 'stable' };
const session = () => Response.json({ did: 'did:plc:abc', handle: 'someone.example.com', accessJwt: 'token' });
const graphemes = (text: string) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].length;

test('a retry rewrites the same record, text is cut to fit, and the link facet has byte offsets', async () => {
	const keys: string[] = []; let url = '';
	for (let i = 0; i < 2; i++) url = await sendToBluesky(account, { ...post, text: '👩🏽‍💻'.repeat(400) }, async (target, init) => {
		if (target.endsWith('createSession')) { expect(JSON.parse(String(init?.body))).toEqual({ identifier: 'someone.example.com', password: 'app-password' }); return session(); }
		expect(target).toBe('https://bsky.social/xrpc/com.atproto.repo.putRecord'); expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
		const body = JSON.parse(String(init?.body)); keys.push(body.rkey);
		expect(body.rkey).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/); expect(body.repo).toBe('did:plc:abc'); expect(body.record.createdAt).toBe('2026-11-06T00:00:00Z');
		expect(graphemes(body.record.text)).toBeLessThanOrEqual(300);
		const bytes = new TextEncoder().encode(body.record.text); const facet = body.record.facets[0];
		expect(new TextDecoder().decode(bytes.slice(facet.index.byteStart, facet.index.byteEnd))).toBe('https://source.example/post');
		return Response.json({ uri: 'at://did:plc:abc/app.bsky.feed.post/' + body.rkey });
	});
	expect(keys[0]).toBe(keys[1]);
	expect(url).toBe(`https://bsky.app/profile/someone.example.com/post/${keys[0]}`);
});

test('mentions are resolved to DIDs, and one that cannot be resolved stops the send', async () => {
	let record: any;
	await sendToBluesky(account, { ...post, draft: 'Thanks @friend.example.org for https://other.example/a.' }, async (target, init) => {
		if (target.endsWith('createSession')) return session();
		if (target.includes('resolveHandle')) { expect(target).toContain('handle=friend.example.org'); return Response.json({ did: 'did:plc:friend' }); }
		record = JSON.parse(String(init?.body)).record; return Response.json({});
	});
	expect(record.text).toBe('Thanks @friend.example.org for https://other.example/a.');
	expect(record.facets.map((facet: any) => facet.features[0])).toEqual([{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:friend' }, { $type: 'app.bsky.richtext.facet#link', uri: 'https://other.example/a' }]);
	await expect(sendToBluesky(account, { ...post, draft: 'Hi @nobody.example.org' }, async target => target.endsWith('createSession') ? session() : Response.json({}))).rejects.toMatchObject({ retryable: false });
});

test('photos go up as blobs in an images embed, with alt text and aspect ratios', async () => {
	let record: Record<string, unknown> = {}; let uploaded = '';
	const bytes = new Uint8Array(64); bytes.set([0xff, 0xd8, 0xff]);
	await sendToBluesky(account, { ...post, media: [{ bytes, type: 'image/jpeg', alt: 'A dog', width: 4000, height: 3000 }] }, async (target, init) => {
		if (target.endsWith('createSession')) return session();
		if (target.endsWith('uploadBlob')) { uploaded = new Headers(init?.headers).get('content-type')!; return Response.json({ blob: { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/jpeg', size: 64 } }); }
		record = JSON.parse(String(init?.body)).record; return Response.json({});
	});
	expect(uploaded).toBe('image/jpeg');
	expect(record.embed).toEqual({ $type: 'app.bsky.embed.images', images: [{ alt: 'A dog', image: { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/jpeg', size: 64 }, aspectRatio: { width: 4000, height: 3000 } }] });
});

test('a thread replies to its first post and to the post before, and resumes after a failure', async () => {
	const records: any[] = []; let saved: SentPart[] = []; let fail = true;
	const fetcher = async (target: string, init?: RequestInit) => {
		if (target.endsWith('createSession')) return session();
		const body = JSON.parse(String(init?.body));
		if (body.record.text === 'Three' && fail) { fail = false; return new Response('', { status: 502 }); }
		records.push(body); return Response.json({ uri: `at://did:plc:abc/app.bsky.feed.post/${body.rkey}`, cid: `cid${records.length}` });
	};
	const progress = { parts: [] as SentPart[], async save(parts: SentPart[]) { saved = structuredClone(parts); } };
	const threaded = { ...post, thread: ['One', 'Two', 'Three'] };
	await expect(sendToBluesky(account, threaded, fetcher, progress)).rejects.toMatchObject({ retryable: true });
	expect(saved).toHaveLength(2);
	const first = await sendToBluesky(account, threaded, fetcher, { ...progress, parts: saved });
	expect(records.map(body => body.record.text)).toEqual(['One', 'Two', 'Three']);
	expect(first).toBe(`https://bsky.app/profile/someone.example.com/post/${records[0].rkey}`);
	expect(records[0].record.reply).toBeUndefined();
	expect(records[2].record.reply).toEqual({ root: { uri: saved[0].id, cid: 'cid1' }, parent: { uri: saved[1].id, cid: 'cid2' } });
	expect(new Set(records.map(body => body.rkey)).size).toBe(3);
});

test('a bad session answer is retried, and the plugin lists Bluesky with its limits', async () => {
	await expect(sendToBluesky(account, post, async () => Response.json({ did: 'nope' }))).rejects.toMatchObject({ retryable: true });
	await expect(sendToBluesky(account, post, async () => new Response('', { status: 401 }))).rejects.toMatchObject({ retryable: false });
	const kit = await createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [blueskySyndicator({ identifier: 'someone.example.com', password: 'hunter2token' })] });
	expect(kit.all(SYNDICATION_TARGETS)).toEqual([{ id: 'bluesky', name: 'Bluesky', limits: { characters: 300, 'link-length': 'actual' } }]);
	expect(kit.all(SYNDICATORS)[0].origins()).toEqual(['https://bsky.app']);
	expect(kit.all(SYNDICATORS)[0].retryWindowMs).toBeUndefined();
	expect(JSON.stringify(kit.describe())).not.toContain('hunter2token');
});

test('a like of a Bluesky post is a like record on the account, and a retry rewrites the same one', async () => {
	const records: any[] = []; let url = '';
	const like = { ...post, text: '', activity: { kind: 'like' as const, url: 'https://bsky.app/profile/Friend.example.org/post/3abc' } };
	for (let i = 0; i < 2; i++) url = await sendToBluesky(account, like, async (target, init) => {
		if (target.endsWith('createSession')) return session();
		if (target.includes('resolveHandle')) { expect(target).toBe('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=friend.example.org'); return Response.json({ did: 'did:plc:friend' }); }
		if (target.includes('getPosts')) { expect(new URL(target).searchParams.get('uris')).toBe('at://did:plc:friend/app.bsky.feed.post/3abc'); return Response.json({ posts: [{ uri: 'at://did:plc:friend/app.bsky.feed.post/3abc', cid: 'bafyliked' }] }); }
		expect(target).toBe('https://bsky.social/xrpc/com.atproto.repo.putRecord');
		records.push(JSON.parse(String(init?.body))); return Response.json({});
	});
	expect(records).toHaveLength(2);
	expect(records[0].rkey).toBe(records[1].rkey);
	expect(records[0]).toMatchObject({ repo: 'did:plc:abc', collection: 'app.bsky.feed.like', record: { $type: 'app.bsky.feed.like', subject: { uri: 'at://did:plc:friend/app.bsky.feed.post/3abc', cid: 'bafyliked' }, createdAt: post.published } });
	expect(records[0].record.text).toBeUndefined();
	expect(url).toBe('https://bsky.app/profile/did:plc:friend/post/3abc');
});

test('a repost by DID skips handle lookup, and a post Bluesky cannot find is not retried', async () => {
	let record: any;
	const repost = { ...post, activity: { kind: 'repost' as const, url: 'https://bsky.app/profile/did:plc:friend/post/3abc' } };
	await sendToBluesky(account, repost, async (target, init) => {
		if (target.endsWith('createSession')) return session();
		expect(target).not.toContain('resolveHandle');
		if (target.includes('getPosts')) return Response.json({ posts: [{ uri: 'at://did:plc:friend/app.bsky.feed.post/3abc', cid: 'bafy' }] });
		record = JSON.parse(String(init?.body)); return Response.json({});
	});
	expect(record).toMatchObject({ collection: 'app.bsky.feed.repost', record: { $type: 'app.bsky.feed.repost', subject: { cid: 'bafy' } } });
	await expect(sendToBluesky(account, repost, async target => target.endsWith('createSession') ? session() : Response.json({ posts: [] }))).rejects.toMatchObject({ retryable: false });
});

test('a like of something that is not a Bluesky post is posted as text, as before', async () => {
	let record: any;
	await sendToBluesky(account, { ...post, activity: { kind: 'like', url: 'https://blog.example.org/post' } }, async (target, init) => {
		if (target.endsWith('createSession')) return session();
		record = JSON.parse(String(init?.body)); return Response.json({});
	});
	expect(record.collection).toBe('app.bsky.feed.post');
});

test('Bluesky post addresses', async () => {
	const { blueskyPostAddress } = await import('../src/index');
	expect(blueskyPostAddress('https://bsky.app/profile/someone.example.com/post/3abc')).toEqual({ actor: 'someone.example.com', rkey: '3abc' });
	expect(blueskyPostAddress('at://did:plc:abc/app.bsky.feed.post/3abc')).toEqual({ actor: 'did:plc:abc', rkey: '3abc' });
	expect(blueskyPostAddress('https://bsky.app/profile/someone.example.com')).toBeUndefined();
	expect(blueskyPostAddress('https://evil.example/profile/a.example.com/post/3abc')).toBeUndefined();
	expect(blueskyPostAddress('http://bsky.app/profile/a.example.com/post/3abc')).toBeUndefined();
});
