import * as runner from 'bun:test';
import { SYNDICATION_TARGETS, SYNDICATORS, createKit, memoryPlatform, type SentPart } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { fediversePostAddress, mastodonLength, mastodonSyndicator, sendToMastodon, uploadMastodonMedia } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, mastodonSyndicator);

const account = { instance: 'https://social.example.org', token: 'secret' };
const post = { url: 'https://source.example/post', text: 'Hello', published: '2026-11-06T00:00:00Z', idempotencyKey: 'stable' };
/** A PNG header, enough to stand for a photo. */
const png = () => { const data = new Uint8Array(64); data.set([137, 80, 78, 71, 13, 10, 26, 10]); return data; };

test('sends the text with a link back and a stable idempotency key', async () => {
	const result = await sendToMastodon(account, post, async (url, init) => {
		expect(url).toBe('https://social.example.org/api/v1/statuses'); expect(new Headers(init?.headers).get('idempotency-key')).toBe('stable'); expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret');
		expect(new URLSearchParams(String(init?.body)).get('status')).toBe('Hello\n\nhttps://source.example/post'); expect(init?.redirect).toBe('manual');
		return Response.json({ url: 'https://social.example.org/@me/123' });
	});
	expect(result).toBe('https://social.example.org/@me/123');
});

test('refuses a status on another origin, a redirect, and a draft that is too long', async () => {
	await expect(sendToMastodon(account, post, async () => Response.json({ url: 'https://unrelated.example/post' }))).rejects.toMatchObject({ retryable: false });
	await expect(sendToMastodon(account, post, async () => new Response('', { status: 302, headers: { location: 'https://unrelated.example/' } }))).rejects.toMatchObject({ retryable: false });
	await expect(sendToMastodon(account, post, async () => new Response('', { status: 503 }))).rejects.toMatchObject({ retryable: true });
	let calls = 0;
	await expect(sendToMastodon(account, { ...post, draft: 'x'.repeat(501) }, async () => { calls++; return new Response(); })).rejects.toMatchObject({ retryable: false });
	expect(calls).toBe(0);
	// A link counts as 23 characters however long it is, and a mention without its domain.
	expect(mastodonLength(`a https://example.com/${'x'.repeat(200)} @someone@social.example.org`)).toBe(2 + 23 + 1 + 8);
});

test('attaches uploaded media with descriptions, waiting while it processes', async () => {
	const calls: { url: string; init?: RequestInit }[] = [];
	const photo = { bytes: png(), type: 'image/png', alt: 'A dog' };
	const result = await sendToMastodon(account, { ...post, media: [photo, { ...photo, alt: '' }] }, async (url, init) => {
		calls.push({ url, init });
		if (url.endsWith('/api/v2/media')) return Response.json({ id: String(calls.length), url: calls.length === 1 ? 'https://files.example/1' : null }, { status: calls.length === 1 ? 200 : 202 });
		if (url.includes('/api/v1/media/')) return Response.json({ id: '2', url: 'https://files.example/2' });
		return Response.json({ url: 'https://social.example.org/@me/9' });
	});
	expect(result).toBe('https://social.example.org/@me/9');
	expect((calls[0].init?.body as FormData).get('description')).toBe('A dog');
	expect((calls[1].init?.body as FormData).has('description')).toBe(false);
	expect(calls[2].url).toBe('https://social.example.org/api/v1/media/2');
	expect(new URLSearchParams(String(calls[3].init?.body)).getAll('media_ids[]')).toEqual(['1', '2']);
	// A failed upload stops before any status is posted.
	await expect(uploadMastodonMedia('https://social.example.org', 't', [photo], async () => new Response('', { status: 422 }))).rejects.toMatchObject({ retryable: false });
});

test('a thread is a reply chain, saved post by post, and a retry continues where it stopped', async () => {
	const bodies: URLSearchParams[] = []; const keys: (string | null)[] = []; let saved: SentPart[] = [];
	let fail = true;
	const fetcher = async (_url: string, init?: RequestInit) => {
		const body = new URLSearchParams(String(init?.body));
		if (body.get('status') === 'Two' && fail) { fail = false; return new Response('', { status: 503 }); }
		bodies.push(body); keys.push(new Headers(init?.headers).get('idempotency-key'));
		return Response.json({ id: `id${bodies.length}`, url: `https://social.example.org/@me/${bodies.length}` });
	};
	const threaded = { ...post, thread: ['One', 'Two', 'Three'] };
	const progress = { parts: [] as SentPart[], async save(parts: SentPart[]) { saved = structuredClone(parts); } };
	await expect(sendToMastodon(account, threaded, fetcher, progress)).rejects.toMatchObject({ retryable: true });
	expect(saved.map(part => part.id)).toEqual(['id1']);
	expect(await sendToMastodon(account, threaded, fetcher, { ...progress, parts: saved })).toBe('https://social.example.org/@me/1');
	expect(bodies.map(body => [body.get('status'), body.get('in_reply_to_id')])).toEqual([['One', null], ['Two', 'id1'], ['Three', 'id2']]);
	expect(keys).toEqual(['stable', 'stable:1', 'stable:2']);
});

test('the plugin lists Mastodon as a syndication target with its limits', async () => {
	const kit = await createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [mastodonSyndicator({ instance: 'https://social.example.org', token: 'hunter2token' })] });
	expect(kit.all(SYNDICATION_TARGETS)).toEqual([{ id: 'mastodon', name: 'Mastodon', limits: { characters: 500, 'link-length': 23 } }]);
	const [syndicator] = kit.all(SYNDICATORS);
	expect(syndicator.origins()).toEqual(['https://social.example.org']); expect(syndicator.retryWindowMs).toBe(45 * 60_000);
	expect(JSON.stringify(kit.describe())).not.toContain('hunter2token');
	await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [mastodonSyndicator({ instance: 'https://social.example.org/web', token: 'x' })] })).rejects.toThrow('HTTPS origin');
});

test('an instance that allows longer posts is set in characters, and the limit follows it', async () => {
	const kit = await createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [mastodonSyndicator({ instance: 'https://social.example.org', token: 'x', characters: 1000 })] });
	expect(kit.all(SYNDICATION_TARGETS)[0].limits).toEqual({ characters: 1000, 'link-length': 23 });
	const long = { ...post, draft: 'x'.repeat(800) };
	expect(await sendToMastodon(account, long, async () => Response.json({ url: 'https://social.example.org/@me/1' }), undefined, 1000)).toBe('https://social.example.org/@me/1');
	await expect(sendToMastodon(account, long, async () => Response.json({ url: 'https://social.example.org/@me/1' }))).rejects.toMatchObject({ retryable: false });
});

test('{link} in written text becomes the post address, moving to a post of its own when it would not fit', async () => {
	const statuses: string[] = [];
	const fetcher = async (_url: string, init?: RequestInit) => { statuses.push(new URLSearchParams(String(init?.body)).get('status')!); return Response.json({ id: `id${statuses.length}`, url: `https://social.example.org/@me/${statuses.length}` }); };
	await sendToMastodon(account, { ...post, draft: 'Written ahead {link}' }, fetcher);
	expect(statuses).toEqual(['Written ahead https://source.example/post']);
	statuses.length = 0;
	await sendToMastodon(account, { ...post, thread: ['One', `${'x'.repeat(490)}\n\n{link}`] }, fetcher);
	expect(statuses).toEqual(['One', 'x'.repeat(490), 'https://source.example/post']);
});

test('a like of a fediverse post is a favourite, found by searching the instance for its address', async () => {
	const calls: string[] = [];
	const result = await sendToMastodon(account, { ...post, text: '', activity: { kind: 'like', url: 'https://other.example.net/@friend/1099' } }, async (url, init) => {
		calls.push(`${init?.method ?? 'GET'} ${url}`);
		expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret');
		if (url.includes('/api/v2/search')) {
			expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ q: 'https://other.example.net/@friend/1099', type: 'statuses', resolve: 'true', limit: '1' });
			return Response.json({ statuses: [{ id: '42', url: 'https://other.example.net/@friend/1099' }] });
		}
		return Response.json({ id: '42' });
	});
	expect(calls).toEqual(['GET https://social.example.org/api/v2/search?q=https%3A%2F%2Fother.example.net%2F%40friend%2F1099&type=statuses&resolve=true&limit=1', 'POST https://social.example.org/api/v1/statuses/42/favourite']);
	expect(result).toBe('https://other.example.net/@friend/1099');
});

test('a repost is a public boost, and a post the instance cannot find is not retried', async () => {
	let body = '';
	const repost = { ...post, activity: { kind: 'repost' as const, url: 'https://social.example.org/@friend/7' } };
	await sendToMastodon(account, repost, async (url, init) => {
		if (url.includes('/api/v2/search')) return Response.json({ statuses: [{ id: '7', url: 'https://social.example.org/@friend/7' }] });
		expect(url).toBe('https://social.example.org/api/v1/statuses/7/reblog'); body = String(init?.body); return Response.json({});
	});
	expect(new URLSearchParams(body).get('visibility')).toBe('public');
	await expect(sendToMastodon(account, repost, async () => Response.json({ statuses: [] }))).rejects.toMatchObject({ retryable: false });
});

test('a like of a Bluesky post or a web page is not a favourite', async () => {
	for (const url of ['https://bsky.app/profile/a.example.com/post/3abc', 'https://blog.example.org/2026/post']) {
		const seen: string[] = [];
		await sendToMastodon(account, { ...post, activity: { kind: 'like', url } }, async target => { seen.push(target); return Response.json({ url: 'https://social.example.org/@me/1' }); });
		expect(seen).toEqual(['https://social.example.org/api/v1/statuses']);
	}
	expect(fediversePostAddress('https://social.example.org/@friend@other.example/123')).toBe(true);
	expect(fediversePostAddress('https://social.example.org/users/friend/statuses/123')).toBe(true);
	expect(fediversePostAddress('https://pleroma.example/notice/AbC123')).toBe(true);
	expect(fediversePostAddress('https://social.example.org/@friend')).toBe(false);
	expect(fediversePostAddress('http://social.example.org/@friend/123')).toBe(false);
});
