import * as runner from 'bun:test';
import { DeliveryError, enqueueDelivery, memoryBlobStore, type ContentStore, type DeliveryEvent, type OutboxJob, type Syndicator, type SyndicationPost } from '@otso/core';
import { parsePost } from '@otso/plugin-preset-markdown';
import { manifestContract } from '@otso/testkit';
import { delivery, deliverPublication, processPublishing, publicationForPost, queuePublication, reconcilePublications, type DeliveryConfig } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, delivery);

const me = 'https://example.com/';
const markdown = '---\ndate: 2026-11-06T12:00:00-05:00\n---\nHello';
/** A content store holding the given files, for reads and for recording syndication links. */
function files(initial: Record<string, string> = {}) {
	const held = new Map(Object.entries(initial));
	const store = { head: async () => 'head', read: async (path: string) => held.has(path) ? { path, sha: 'sha', content: held.get(path)! } : null, write: async (path: string, content: string) => { held.set(path, content); return { sha: 'sha2', commit: 'c' }; } } as unknown as ContentStore;
	return { held, factory: () => store };
}
/** A network that records what it was asked to send. */
function network(overrides: Partial<Syndicator> = {}) {
	const sent: SyndicationPost[] = [];
	const syndicator: Syndicator = { id: 'social', name: 'Social', photos: { count: 4, alt: 1500, bytes: 1_000_000, types: ['image/png', 'image/jpeg'] }, origins: () => ['https://social.example.org'],
		async send(post) { sent.push(post); return `https://social.example.org/@me/${sent.length}`; }, ...overrides };
	return { syndicator, sent };
}
function setup(options: { store?: ReturnType<typeof files>; syndicators?: Syndicator[]; publicCheck?: 'revision' | 'reachable' } = {}) {
	const state = memoryBlobStore();
	const config: DeliveryConfig = { me, state, store: (options.store ?? files()).factory, syndicators: () => options.syndicators ?? [], publicCheck: options.publicCheck ?? 'revision', manifestPath: '/publishing.json' };
	return { state, config, outbox: () => state.keys().filter(key => key.startsWith('private/outbox/')) };
}
const event: DeliveryEvent = { source: 'https://example.com/2026/11/06/note/', revision: 'a'.repeat(64), action: 'publish', targets: ['https://target.example.org/post'], syndicateTo: [], text: 'Hello', published: '2026-11-06T12:00:00-05:00' };
const job = (payload = event): OutboxJob => ({ id: 'job', event: structuredClone(payload), status: 'running', attempts: 1, createdAt: 0, nextAttemptAt: 0, leaseUntil: 300000, progress: { webmentions: [], syndication: {}, syndicationStartedAt: {} } });
const page = (revision = event.revision) => new Response(`<html><head><meta name="publishing-revision" content="${revision}"></head></html>`);
const none = async () => {};

test('delivery waits for the intended public revision and checkpoints accepted Webmentions', async () => {
	const { config } = setup(); let sends = 0;
	const task = job();
	const fetcher = async (url: string) => { if (url === event.source) return page(); if (url === event.targets[0]) return new Response('<link rel="webmention" href="/mention">'); sends++; return new Response(null, { status: 202 }); };
	await expect(deliverPublication(config, job(), none, { publicFetch: async () => page('b'.repeat(64)) })).rejects.toMatchObject({ retryable: true });
	expect(sends).toBe(0);
	expect(await deliverPublication(config, task, none, { publicFetch: fetcher })).toBe('done'); expect(task.progress.webmentions).toEqual(event.targets); expect(sends).toBe(1);
	expect(await deliverPublication(config, task, none, { publicFetch: fetcher })).toBe('done'); expect(sends).toBe(1);
});

test('with publicCheck "reachable", a page that answers 200 is enough', async () => {
	const { config } = setup({ publicCheck: 'reachable' }); let sends = 0;
	const fetcher = async (url: string) => { if (url === event.source) return new Response('<html></html>'); if (url === event.targets[0]) return new Response('<link rel="webmention" href="/mention">'); sends++; return new Response(null, { status: 202 }); };
	expect(await deliverPublication(config, job(), none, { publicFetch: fetcher })).toBe('done'); expect(sends).toBe(1);
	await expect(deliverPublication(config, job(), none, { publicFetch: async () => new Response(null, { status: 404 }) })).rejects.toMatchObject({ retryable: true });
});

test('a newer stored source supersedes queued work even while the old page is static', async () => {
	const payload = { ...event, sourcePath: 'notes/2026-11-06-note.md' };
	const { config } = setup({ store: files({ [payload.sourcePath]: markdown }) }); let publicCalls = 0;
	expect(await deliverPublication(config, job(payload), none, { publicFetch: async () => { publicCalls++; return page(); } })).toBe('superseded'); expect(publicCalls).toBe(0);
});

test('an old queued destination cannot syndicate an imported record back out', async () => {
	const raw = '---\ndate: 2026-11-06T12:00:00-05:00\npesos-source: [social:post:123]\n---\nImported';
	const publication = await publicationForPost(parsePost(raw, 'notes', '2026-11-06-import.md'), me);
	const { syndicator, sent } = network();
	const { config } = setup({ store: files({ [publication.sourcePath!]: raw }), syndicators: [syndicator] });
	const task = job({ ...event, source: publication.url, sourcePath: publication.sourcePath, revision: publication.revision, targets: [], syndicateTo: ['social'] });
	expect(await deliverPublication(config, task, none, { publicFetch: async () => page(publication.revision) })).toBe('done');
	expect(task.progress.syndication).toEqual({}); expect(sent).toHaveLength(0);
});

test('removal Webmentions wait for a public 404 or 410', async () => {
	const { config } = setup(); const task = job({ ...event, action: 'remove' });
	await expect(deliverPublication(config, task, none, { publicFetch: async () => new Response('Old static page') })).rejects.toMatchObject({ retryable: true });
	let sends = 0; await deliverPublication(config, task, none, { publicFetch: async url => url === event.source ? new Response(null, { status: 410 }) : url === event.targets[0] ? new Response('', { headers: { Link: '<https://target.example.org/mention>; rel="webmention"' } }) : (sends++, new Response(null, { status: 202 })) }); expect(sends).toBe(1);
});

test('the first manifest sends nothing historical; later changes and removals enqueue work', async () => {
	const { state, outbox } = setup(); const publication = await publicationForPost(parsePost(markdown, 'notes', '2026-11-06-note.md'), me); publication.targets = event.targets;
	await reconcilePublications(state, [publication], 0); expect(outbox()).toHaveLength(0);
	await reconcilePublications(state, [{ ...publication, revision: 'b'.repeat(64) }], 1); expect(outbox()).toHaveLength(1);
	await reconcilePublications(state, [], 2); expect(outbox()).toHaveLength(2);
});

test('a draft never enqueues delivery, and a public post with a link does', async () => {
	const { state, config, outbox } = setup();
	const draft = '---\ndate: 2026-11-06T12:00:00-05:00\npost-status: draft\nsyndicationTargets: [social]\n---\nhttps://target.example.org/post';
	expect(await queuePublication(config, { path: 'notes/2026-11-06-draft.md', markdown: draft })).toBe(true); expect(state.keys()).toHaveLength(0);
	expect(await queuePublication(config, { path: 'notes/2026-11-06-note.md', markdown: '---\ndate: 2026-11-06T12:00:00-05:00\n---\nSee https://target.example.org/post' })).toBe(true); expect(outbox()).toHaveLength(1);
	// Unpublishing a post that was public queues a removal for the same targets.
	expect(await queuePublication(config, { path: 'notes/2026-11-06-note.md', markdown: '---\ndate: 2026-11-06T12:00:00-05:00\npost-status: draft\n---\nGone', previous: '---\ndate: 2026-11-06T12:00:00-05:00\n---\nSee https://target.example.org/post' })).toBe(true);
	const jobs = await Promise.all(outbox().map(async key => (await (await state.get(key))!.json<OutboxJob>()).event.action));
	expect(jobs.sort()).toEqual(['publish', 'remove']);
});

test('a post is syndicated once across revisions, and its link is saved on the post', async () => {
	const publication = await publicationForPost(parsePost(markdown, 'notes', '2026-11-06-note.md'), me);
	const store = files({ [publication.sourcePath!]: markdown });
	const { syndicator, sent } = network();
	const { config } = setup({ store, syndicators: [syndicator] });
	const payload = { ...event, source: publication.url, revision: publication.revision, sourcePath: publication.sourcePath, targets: [], syndicateTo: ['social'] };
	const first = job(payload); await deliverPublication(config, first, none, { publicFetch: async () => page(publication.revision), now: () => 1 });
	expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ url: publication.url, text: 'Hello' }); expect(sent[0].idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
	expect(store.held.get(publication.sourcePath!)).toContain('https://social.example.org/@me/1');
	// Recording the link is bookkeeping, not a new revision, and a second job finds the receipt.
	const after = await publicationForPost(parsePost(store.held.get(publication.sourcePath!)!, 'notes', '2026-11-06-note.md'), me);
	expect(after.revision).toBe(publication.revision);
	const second = job(payload); await deliverPublication(config, second, none, { publicFetch: async () => page(publication.revision), now: () => 1000 });
	expect(sent).toHaveLength(1); expect(second.progress.syndication.social).toBe('https://social.example.org/@me/1');
});

test('an unknown outcome is never retried past the network\'s idempotency window', async () => {
	let posts = 0; let now = 1;
	const { syndicator } = network({ retryWindowMs: 45 * 60_000, async send() { posts++; throw new DeliveryError('Ambiguous send', true); } });
	const { config } = setup({ syndicators: [syndicator] });
	const task = job({ ...event, targets: [], syndicateTo: ['social'] });
	await expect(deliverPublication(config, task, none, { publicFetch: async () => page(), now: () => now })).rejects.toMatchObject({ retryable: true });
	now += 46 * 60_000; await expect(deliverPublication(config, job(task.event), none, { publicFetch: async () => page(), now: () => now })).rejects.toMatchObject({ retryable: false }); expect(posts).toBe(1);
});

test('a target without Webmention is recorded apart from successful sends, and a missing syndicator retries', async () => {
	const { config } = setup(); const task = job();
	await deliverPublication(config, task, none, { publicFetch: async url => url === event.source ? page() : new Response('No discovery endpoint') });
	expect(task.progress.webmentions).toEqual([]);
	expect(task.progress.webmentionFailures?.[event.targets[0]]).toBe('rejected_or_unsupported');
	await expect(deliverPublication(config, job({ ...event, targets: [], syndicateTo: ['absent'] }), none, { publicFetch: async () => page() })).rejects.toMatchObject({ retryable: true });
});

test('manifest recovery reuses the durable transition instead of sending twice', async () => {
	const { state, config, outbox } = setup();
	await reconcilePublications(state, [], 0);
	const body = '---\ndate: 2026-11-06T12:00:00-05:00\n---\nhttps://target.example.org/post';
	await queuePublication(config, { path: 'notes/2026-11-06-note.md', markdown: body, commit: 'commit-1' });
	const publication = await publicationForPost(parsePost(body, 'notes', '2026-11-06-note.md'), me);
	await reconcilePublications(state, [publication], 1);
	expect(outbox()).toHaveLength(1); expect((await (await state.get(outbox()[0]))!.json<OutboxJob>()).event.generation).toBe('commit-1');
});

test('a renamed post is the same publication: no removal of the old address', async () => {
	const { state, outbox } = setup();
	const before = await publicationForPost(parsePost(markdown, 'notes', '2026-11-06-note.md'), me); before.targets = event.targets;
	await reconcilePublications(state, [before], 0);
	const renamed = '---\ndate: 2026-11-06T12:00:00-05:00\n_micropubPreviousUrls:\n  - /2026/11/06/note/\n---\nHello';
	const after = await publicationForPost(parsePost(renamed, 'notes', '2026-11-06-better.md'), me); after.targets = event.targets;
	expect(after.previousUrls).toEqual(['https://example.com/2026/11/06/note/']);
	await reconcilePublications(state, [after], 1);
	const jobs = await Promise.all(outbox().map(async key => (await state.get(key))!.json<OutboxJob>()));
	expect(jobs.map(job => [job.event.action, job.event.source])).toEqual([['publish', 'https://example.com/2026/11/06/better/']]);
	expect(jobs[0].event.previousSources).toEqual(['https://example.com/2026/11/06/note/']);
});

test('a scheduled run reads the manifest, then works the outbox', async () => {
	const { state, config } = setup();
	await enqueueDelivery(state, event, 0);
	let sends = 0;
	const result = await processPublishing(config, { now: () => 1000, publicFetch: async url => {
		if (url === 'https://example.com/publishing.json') return Response.json({ version: 1, publications: [] });
		if (url === event.source) return page(); if (url === event.targets[0]) return new Response('<link rel="webmention" href="/mention">'); sends++; return new Response(null, { status: 202 });
	} });
	expect(result).toEqual({ processed: 1, failed: 0 }); expect(sends).toBe(1);
});

test('a network sends the text written for it, else the shared text', async () => {
	const social = network(), other = network({ id: 'other', name: 'Other', origins: () => ['https://other.example.org'] });
	const { config } = setup({ syndicators: [social.syndicator, other.syndicator] });
	const payload = { ...event, targets: [], syndicateTo: ['social', 'other'], thread: ['Shared'], threads: { social: ['Own one', 'Own two'] } };
	await deliverPublication(config, job(payload), none, { publicFetch: async () => page(), now: () => 1 });
	expect(social.sent[0]).toMatchObject({ thread: ['Own one', 'Own two'] });
	expect(other.sent[0]).toMatchObject({ draft: 'Shared' }); expect(other.sent[0].thread).toBeUndefined();
});

test('a like hands the liked address to the network, so it can like it natively', async () => {
	const liked = '---\ndate: 2026-11-06T12:00:00-05:00\nlike-of:\n  - https://bsky.app/profile/friend.example.org/post/3abc\n---\n';
	const publication = await publicationForPost(parsePost(liked, 'likes', '2026-11-06-like.md'), me);
	expect(publication.activity).toEqual({ kind: 'like', url: 'https://bsky.app/profile/friend.example.org/post/3abc' });
	const { syndicator, sent } = network();
	const { config } = setup({ store: files({ [publication.sourcePath!]: liked }), syndicators: [syndicator] });
	await deliverPublication(config, job({ ...event, source: publication.url, revision: publication.revision, sourcePath: publication.sourcePath, targets: [], syndicateTo: ['social'], activity: publication.activity }), none, { publicFetch: async () => page(publication.revision), now: () => 1 });
	expect(sent[0].activity).toEqual({ kind: 'like', url: 'https://bsky.app/profile/friend.example.org/post/3abc' });
});
