import * as runner from 'bun:test';
import { createKit, memoryBlobStore, memoryPlatform } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { publishFeedUpdates, websub } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, websub);

const HUB = 'https://hub.example.net/';
const PATHS = ['/feed.xml', '/feed.json'];
/** The site's feeds and the hub in one fake network. */
function network(text: string, hubStatus = 204) {
	const pings: string[] = [];
	const state = { text };
	const fetcher = (async (url: string, init?: RequestInit) => {
		if (url === HUB) { pings.push(String(init?.body)); return new Response(null, { status: hubStatus }); }
		const path = new URL(url).pathname;
		return PATHS.includes(path) && state.text ? new Response(`${path} ${state.text}`) : new Response('', { status: 404 });
	}) as typeof fetch;
	return { pings, fetcher, state };
}
const config = () => ({ origin: 'https://example.com', hub: HUB, feeds: PATHS, state: memoryBlobStore() });

test('pings the hub for each feed once per change', async () => {
	const site = config(); const { pings, fetcher, state } = network('one');
	expect(await publishFeedUpdates(site, fetcher)).toEqual({ status: 'pinged', feeds: 2 });
	expect(pings.map(body => new URLSearchParams(body).get('hub.url'))).toEqual(['https://example.com/feed.xml', 'https://example.com/feed.json']);
	expect(new URLSearchParams(pings[0]).get('hub.mode')).toBe('publish');
	expect(await publishFeedUpdates(site, fetcher)).toEqual({ status: 'unchanged' });
	expect(pings).toHaveLength(2);
	state.text = 'two';
	expect(await publishFeedUpdates(site, fetcher)).toMatchObject({ status: 'pinged' });
	expect(pings).toHaveLength(4);
});

test('retries next run when the hub fails, and a missing feed fails without pinging', async () => {
	const site = config();
	await expect(publishFeedUpdates(site, network('one', 503).fetcher)).rejects.toThrow('503');
	expect(site.state.keys()).toHaveLength(0);
	expect(await publishFeedUpdates(site, network('one').fetcher)).toMatchObject({ status: 'pinged' });
	const missing = network('');
	await expect(publishFeedUpdates(config(), missing.fetcher)).rejects.toThrow('404');
	expect(missing.pings).toHaveLength(0);
});

test('as a plugin it runs on the schedule in production, and never from a preview', async () => {
	const { pings, fetcher } = network('one');
	const plugins = () => [websub({ hub: HUB, feeds: PATHS })];
	const kit = await createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: plugins(), fetch: fetcher });
	expect(await kit.scheduled(new Date('2026-11-06T12:00:00Z'))).toEqual([{ plugin: 'websub', task: 'ping', status: 'ran', result: { status: 'pinged', feeds: 2 } }]);
	expect((await kit.scheduled(new Date('2026-11-06T12:01:00Z')))[0].status).toBe('not-due');
	expect((await kit.scheduled(new Date('2026-11-06T12:05:00Z')))[0]).toMatchObject({ status: 'ran', result: { status: 'unchanged' } });
	expect(pings).toHaveLength(2);
	const preview = await createKit({ me: 'https://example.com/', platform: memoryPlatform({ mode: 'preview' }), plugins: plugins(), fetch: fetcher });
	expect((await preview.scheduled())[0].status).toBe('skipped');
	await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [websub({ hub: HUB, feeds: ['feed.xml'] })] })).rejects.toThrow('paths on the site');
});
