import * as runner from 'bun:test';
import { AUTH, ProtocolError, createKit, definePlugin, memoryPlatform } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { mentions } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, mentions);

const TARGET = 'https://example.com/2025/09/29/slug/';
const entry = (id: number, property: string, author: string) => ({
	type: 'entry', 'wm-id': id, 'wm-property': property, 'wm-target': TARGET, 'wm-source': `https://other.example.net/${id}`,
	'wm-received': '2025-09-30T19:02:40Z', 'wm-private': false, url: `https://other.example.net/${id}`, published: '2025-09-29T15:55:48+00:00',
	author: { type: 'card', name: author, url: `https://other.example.net/@${author}` }
});
const ALL = [entry(1, 'like-of', 'ada'), entry(2, 'in-reply-to', 'bob')];
/** webmention.io answering its domain listing, and a site with no list of social copies. */
const network = (async (input: string) => {
	const url = new URL(input);
	if (url.hostname !== 'webmention.io') return new Response('', { status: 404 });
	if (url.searchParams.get('token') !== 'hunter2token') return new Response('no', { status: 401 });
	const since = Number(url.searchParams.get('since_id'));
	return Response.json({ children: ALL.filter(mention => mention['wm-id'] > since) });
}) as typeof fetch;
/** Stands in for an auth plugin: one token, the owner's. */
const auth = definePlugin({
	manifest: { id: 'test-auth', kind: 'auth', version: '1.0.0', capabilities: [] },
	setup(kit) {
		kit.provide(AUTH, { async authorize(request) {
			if (request.headers.get('Authorization') !== 'Bearer owner-token') throw new ProtocolError(401, 'unauthorized', 'That token is not valid.');
			return { me: kit.me };
		} });
	}
});
const site = () => createKit({ me: 'https://example.com/', platform: memoryPlatform(), fetch: network, plugins: [auth(), mentions({ webmentionIoToken: 'hunter2token' })] });
const get = async (kit: Awaited<ReturnType<typeof site>>, query: string, token?: string) => {
	const response = await kit.fetch(new Request(`https://example.com/api/webmentions${query}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined));
	return { status: response!.status, cache: response!.headers.get('cache-control'), body: await response!.json() as any };
};

test('a scheduled run copies mentions, and pages read them by post', async () => {
	const kit = await site();
	const reports = await kit.scheduled(new Date('2026-11-06T12:00:00Z'));
	expect(reports.map(report => [report.task, report.status])).toEqual([['webmentions', 'ran'], ['backfeed', 'ran']]);
	const page = await get(kit, '?target=/2025/09/29/slug/');
	expect(page.status).toBe(200);
	expect(page.body.archived).toBe(true);
	expect(page.body.owner).toBe(false);
	expect(page.body.mentions.map((mention: { id: number }) => mention.id)).toEqual([1, 2]);
	expect(page.body.moderation).toBeUndefined();
	const counts = await get(kit, '?counts');
	expect(counts.body.counts['/2025/09/29/slug/']).toBeDefined();
	expect((await get(kit, '')).status).toBe(400);
	expect(JSON.stringify(kit.describe())).not.toContain('hunter2token');
});

test('only the owner hides a mention, and visitors stop receiving it', async () => {
	const kit = await site();
	await kit.scheduled(new Date('2026-11-06T12:00:00Z'));
	const hide = (token?: string) => kit.fetch(new Request('https://example.com/api/webmentions', {
		method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify({ action: 'hide', id: 2 })
	}));
	expect((await hide())!.status).toBe(401);
	expect((await hide('someone-else'))!.status).toBe(401);
	expect((await hide('owner-token'))!.status).toBe(200);
	const visitor = await get(kit, '?target=/2025/09/29/slug/');
	expect(visitor.body.mentions.map((mention: { id: number }) => mention.id)).toEqual([1]);
	expect(visitor.cache).toContain('public');
	const owner = await get(kit, '?target=/2025/09/29/slug/', 'owner-token');
	expect(owner.body.mentions.map((mention: { id: number; hidden: boolean }) => [mention.id, mention.hidden])).toEqual([[1, false], [2, true]]);
	expect(owner.body.owner).toBe(true);
	expect(owner.cache).toBe('no-store');
	expect((await get(kit, '?target=/2025/09/29/slug/', 'someone-else')).status).toBe(401);
});
