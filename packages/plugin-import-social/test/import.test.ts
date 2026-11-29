import * as runner from 'bun:test';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKit, memoryBlobStore, memoryPlatform, type PublicFetcher } from '@otso/core';
import { readDocument } from '@otso/plugin-preset-markdown';
import filesStore, { createFileStore } from '@otso/plugin-store-files';
import { manifestContract } from '@otso/testkit';
import { importSocial, processImport, type ImportConfig } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, importSocial);

const DID = 'did:plc:abcdef';
const TEXT = 'to play in a place where there is resonance';
const status = (id: string, extra: Record<string, unknown> = {}) => ({ account: { locked: false }, id, url: `https://social.example.org/@owner/${id}`, created_at: '2026-11-07T01:00:00Z', visibility: 'public', content: `<p>Post ${id}</p>`, media_attachments: [], ...extra });
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

interface Network { statuses?: unknown[]; favourites?: unknown[]; posts?: unknown[]; likes?: unknown[]; reposts?: unknown[]; failMastodon?: boolean }
/** Mastodon and Bluesky answering from fixed lists. */
function network(lists: Network) {
	const seen: string[] = [];
	const fetcher: PublicFetcher = async (input, init) => {
		const url = new URL(input);
		seen.push(url.href);
		if (url.hostname === 'social.example.org') {
			if (url.pathname === '/image.png') return new Response(PNG, { headers: { 'content-type': 'image/png' } });
			if (lists.failMastodon) return new Response('', { status: 503 });
			if (new Headers(init?.headers).get('authorization') !== 'Bearer hunter2token' && !url.pathname.startsWith('/api/v1/statuses/')) return new Response('', { status: 401 });
			if (url.pathname.endsWith('/verify_credentials')) return Response.json({ id: '1' });
			if (url.pathname === '/api/v1/accounts/1/statuses') return Response.json(lists.statuses ?? []);
			if (url.pathname === '/api/v1/favourites') return Response.json(lists.favourites ?? []);
			const id = url.pathname.match(/^\/api\/v1\/statuses\/(\d+)$/)?.[1];
			if (id) return Response.json(status(id));
		}
		if (url.pathname === '/xrpc/com.atproto.identity.resolveHandle') return Response.json({ did: DID });
		if (url.pathname === '/xrpc/com.atproto.repo.listRecords') return Response.json({ records: { 'app.bsky.feed.post': lists.posts, 'app.bsky.feed.like': lists.likes, 'app.bsky.feed.repost': lists.reposts }[url.searchParams.get('collection')!] ?? [] });
		if (url.pathname === '/xrpc/app.bsky.feed.getPostThread') {
			const uri = url.searchParams.get('uri')!;
			return Response.json({ thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: { uri, record: { text: 'x' }, author: { did: uri.split('/')[2] } } } });
		}
		if (url.pathname === '/xrpc/app.bsky.actor.getProfile') return Response.json({ did: url.searchParams.get('actor'), handle: 'owner.example.com' });
		return new Response('', { status: 404 });
	};
	return { fetcher, seen };
}

async function site(extra: Partial<ImportConfig> = {}) {
	const dir = await mkdtemp(join(tmpdir(), 'otso-import-'));
	const store = createFileStore({ dir });
	const state = memoryBlobStore();
	const config: ImportConfig = { me: 'https://example.com/', timeZone: 'America/New_York', state, store, likes: true, reposts: true, mastodon: { instance: 'https://social.example.org', token: 'hunter2token' }, ...extra };
	const files = async () => (await store.paths()) ? [...(await store.paths())!].sort() : [];
	const read = async (path: string) => readDocument(await readFile(join(dir, path), 'utf8')).properties;
	return { dir, store, state, config, files, read };
}

test('your posts and likes come in once, with local dates, and a second run adds nothing', async () => {
	const { config, files, read, state } = await site();
	const net = network({ statuses: [status('123')], favourites: [status('900', { url: 'https://social.example.org/@someone/900' })] });
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 2, merged: 0, feeds: 2, failedFeeds: 0 });
	expect(await files()).toEqual(['likes/2026-11-06-900.md', 'notes/2026-11-06-123.md']);
	const note = await read('notes/2026-11-06-123.md');
	expect(note).toMatchObject({ content: ['Post 123'], published: ['2026-11-06T20:00:00-05:00'], syndication: ['https://social.example.org/@owner/123'], 'pesos-source': ['mastodon:post:123'] });
	expect(note['mp-syndicate-to']).toBeUndefined();
	expect(await read('likes/2026-11-06-900.md')).toMatchObject({ 'like-of': ['https://social.example.org/@someone/900'] });
	expect(state.keys()).toContain('private/pesos/state.json');
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 0, merged: 0 });
	// Even with its checkpoint lost, the site's own files say what is already here.
	await state.delete('private/pesos/state.json');
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 0, skipped: 2 });
	expect((await files()).length).toBe(2);
});

test('a post the site sent out itself is not imported, and neither is a like of it', async () => {
	const { config, store, files } = await site();
	await store.writeMany([{ path: 'notes/2026-11-06-hello.md', content: '---\ndate: 2026-11-06T12:00:00-05:00\nsyndication:\n  - https://social.example.org/@owner/123\n---\nHello' }], { expectedHead: await store.head(), message: 'seed' });
	const net = network({ statuses: [status('123')], favourites: [status('123')] });
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 0, skipped: 2 });
	expect(await files()).toEqual(['notes/2026-11-06-hello.md']);
});

test('a post still being sent blocks the run, and one sent but not yet recorded is recognized', async () => {
	const { config, store, state, files } = await site();
	await store.writeMany([{ path: 'notes/2026-11-06-hello.md', content: '---\ndate: 2026-11-06T12:00:00-05:00\n---\nHello' }], { expectedHead: await store.head(), message: 'seed' });
	const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('https://example.com/2026/11/06/hello/\0mastodon'))), b => b.toString(16).padStart(2, '0')).join('');
	const net = network({ statuses: [status('123')] });
	await state.put(`private/syndication/${digest}.json`, JSON.stringify({ status: 'sending' }));
	await expect(processImport(config, { fetcher: net.fetcher })).rejects.toThrow('pending reconciliation');
	await state.put(`private/syndication/${digest}.json`, JSON.stringify({ status: 'sent', url: 'https://social.example.org/@owner/123' }));
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 0, skipped: 1 });
	expect(await files()).toEqual(['notes/2026-11-06-hello.md']);
});

test('the same words on Bluesky and Mastodon become one post', async () => {
	const { config, files, read } = await site({ bluesky: { identifier: 'owner.example.com', service: 'https://bsky.social' } });
	const posts = [{ uri: `at://${DID}/app.bsky.feed.post/abc`, value: { createdAt: '2026-11-07T00:59:00Z', text: TEXT } }];
	const net = network({ posts, statuses: [status('123', { content: `<p>${TEXT}</p>` })] });
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 1, merged: 1 });
	expect(await files()).toEqual(['notes/2026-11-06-123.md']);
	const note = await read('notes/2026-11-06-123.md');
	expect(note.syndication).toEqual(['https://social.example.org/@owner/123', 'https://bsky.app/profile/owner.example.com/post/abc']);
	expect(note['pesos-source']).toEqual(['mastodon:post:123', `at://${DID}/app.bsky.feed.post/abc`]);
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 0, merged: 0 });
});

test('likes and reposts can be left out, and a Bluesky like needs a public target', async () => {
	const like = { uri: `at://${DID}/app.bsky.feed.like/l1`, value: { createdAt: '2026-11-07T01:00:00Z', subject: { uri: 'at://did:plc:other/app.bsky.feed.post/p1' } } };
	const repost = { uri: `at://${DID}/app.bsky.feed.repost/r1`, value: { createdAt: '2026-11-07T01:00:00Z', subject: { uri: 'at://did:plc:other/app.bsky.feed.post/p2' } } };
	const bluesky = { identifier: 'owner.example.com', service: 'https://bsky.social' };
	const all = await site({ mastodon: undefined, bluesky });
	expect(await processImport(all.config, { fetcher: network({ likes: [like], reposts: [repost] }).fetcher })).toMatchObject({ imported: 2, feeds: 3 });
	expect(await all.files()).toEqual(['likes/2026-11-06-p1.md', 'reposts/2026-11-06-p2.md']);
	const none = await site({ mastodon: undefined, bluesky, likes: false, reposts: false });
	const quiet = network({ likes: [like], reposts: [repost], statuses: [] });
	expect(await processImport(none.config, { fetcher: quiet.fetcher })).toMatchObject({ imported: 0, feeds: 1 });
	expect(quiet.seen.some(url => url.includes('feed.like'))).toBe(false);
	const boosts = await site({ reposts: false });
	expect(await processImport(boosts.config, { fetcher: network({ statuses: [status('456', { reblog: status('900', { url: 'https://social.example.org/@someone/900' }) })] }).fetcher })).toMatchObject({ imported: 0, skipped: 1 });
});

test('a dry run writes nothing, and a second run waits while one is under way', async () => {
	const { config, files, state } = await site();
	const net = network({ statuses: [status('123')] });
	expect(await processImport(config, { fetcher: net.fetcher, dryRun: true })).toMatchObject({ imported: 1, dryRun: true });
	expect(await files()).toEqual([]);
	expect(state.keys()).not.toContain('private/pesos/state.json');
	await state.put('private/pesos/lease.json', JSON.stringify({ until: Date.now() + 60_000 }));
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 0, busy: true });
	expect(await files()).toEqual([]);
});

test('one network being down leaves the other working', async () => {
	const events: Record<string, unknown>[] = [];
	const { config, files } = await site({ bluesky: { identifier: 'owner.example.com', service: 'https://bsky.social' }, log: entry => events.push(entry) });
	const posts = [{ uri: `at://${DID}/app.bsky.feed.post/abc`, value: { createdAt: '2026-11-07T00:59:00Z', text: 'Still here' } }];
	expect(await processImport(config, { fetcher: network({ posts, failMastodon: true }).fetcher })).toMatchObject({ imported: 1, failedFeeds: 1 });
	expect(await files()).toEqual(['notes/2026-11-06-abc.md']);
	const failure = events.find(entry => entry.event === 'import_feed_failed')!;
	expect(failure).toMatchObject({ code: 'upstream_status', status: 503 });
	expect(JSON.stringify(events)).not.toContain('hunter2token');
});

test('photos are copied into the media store, and a long history comes in a few posts at a time', async () => {
	const media = memoryBlobStore();
	const { config, read, files } = await site({ media: { blobs: media, prefix: 'uploads/' } });
	const statuses = [status('5', { media_attachments: [{ type: 'image', url: 'https://social.example.org/image.png', description: 'A square' }] }), status('4'), status('3')];
	const net = network({ statuses });
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 2 });
	const [photo] = (await read('photos/2026-11-06-5.md')).photo as { url: string; alt: string }[];
	expect(photo.alt).toBe('A square');
	expect(photo.url).toMatch(/^https:\/\/example\.com\/media\/social\/[a-f0-9]{64}\.png$/);
	expect(media.keys()).toEqual([`uploads/${photo.url.split('/media/')[1]}`]);
	expect(await processImport(config, { fetcher: net.fetcher })).toMatchObject({ imported: 1 });
	expect((await files()).length).toBe(3);
});

test('as a plugin it imports on the schedule in production and never from a preview', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'otso-import-kit-'));
	const net = network({ statuses: [status('123')] });
	// Addresses are checked through DNS over HTTPS before a request is made.
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.hostname === 'cloudflare-dns.com') return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] });
		return net.fetcher(url.href, init);
	}) as typeof fetch;
	const plugins = () => [filesStore({ dir }), importSocial({ mastodonInstance: 'https://social.example.org', mastodonToken: 'hunter2token' })];
	const preview = await createKit({ me: 'https://example.com/', platform: memoryPlatform({ mode: 'preview' }), plugins: plugins(), fetch: fetcher });
	expect((await preview.scheduled())[0].status).toBe('skipped');
	const kit = await createKit({ me: 'https://example.com/', timeZone: 'America/New_York', platform: memoryPlatform(), plugins: plugins(), fetch: fetcher });
	const [report] = await kit.scheduled(new Date('2026-11-08T12:00:00Z'));
	expect(report).toMatchObject({ plugin: 'import-social', task: 'import', status: 'ran', result: { imported: 1 } });
	expect(await readdir(join(dir, 'notes'))).toEqual(['2026-11-06-123.md']);
	expect(JSON.stringify(kit.describe())).not.toContain('hunter2token');
	await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [importSocial({})] })).rejects.toThrow('Mastodon server or a Bluesky handle');
	await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [importSocial({ mastodonInstance: 'https://social.example.org' })] })).rejects.toThrow('both');
});
