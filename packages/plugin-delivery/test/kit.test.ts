import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKit, memoryPlatform } from '@otso/core';
import { introspectionAuth } from '@otso/plugin-auth-introspection';
import { micropub } from '@otso/plugin-micropub';
import { markdownPreset, parsePost } from '@otso/plugin-preset-markdown';
import { filesStore } from '@otso/plugin-store-files';
import { mastodonSyndicator } from '@otso/plugin-syndicate-mastodon';
import { delivery, publicationRevision } from '../src/index';

/**
 * The whole path with real plugins: a Micropub client posts a note that links another site
 * and asks for Mastodon, and the scheduled run sends the Webmention and the status, then
 * saves the status link on the post. Only the network is faked.
 */
test('a post made over Micropub is delivered by the scheduled run', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'otso-delivery-'));
	const sent: { webmention?: string; status?: string; idempotency?: string | null } = {};
	let live = false;
	const postFile = async () => { const [name] = await readdir(join(dir, 'notes')); return { name, markdown: await readFile(join(dir, 'notes', name), 'utf8') }; };
	const network = (async (url: string, init?: RequestInit) => {
		const target = new URL(url);
		if (target.hostname === 'cloudflare-dns.com') return Response.json({ Status: 0, Answer: target.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] });
		if (url === 'https://auth.example/introspect') return Response.json({ active: true, me: 'https://example.com/', scope: 'create' });
		if (url === 'https://example.com/publishing.json') return new Response('', { status: 404 });
		if (target.origin === 'https://example.com') {
			// The site's own build: the page appears once "deployed", carrying the post's revision.
			if (!live) return new Response('', { status: 404 });
			const { name, markdown } = await postFile();
			return new Response(`<html><head><meta name="publishing-revision" content="${await publicationRevision(parsePost(markdown, 'notes', name))}"></head></html>`);
		}
		if (url === 'https://friend.example.net/post') return new Response('<link rel="webmention" href="https://friend.example.net/webmention">');
		if (url === 'https://friend.example.net/webmention') { sent.webmention = String(init?.body); return new Response(null, { status: 202 }); }
		if (url === 'https://social.example.org/api/v1/statuses') { sent.status = new URLSearchParams(String(init?.body)).get('status')!; sent.idempotency = new Headers(init?.headers).get('idempotency-key'); return Response.json({ id: '1', url: 'https://social.example.org/@me/1' }); }
		return new Response('', { status: 404 });
	}) as typeof fetch;
	const platform = memoryPlatform();
	const kit = await createKit({
		me: 'https://example.com/', timeZone: 'America/Toronto', platform, fetch: network,
		plugins: [markdownPreset(), introspectionAuth({ endpoint: 'https://auth.example/introspect' }), filesStore({ dir }), mastodonSyndicator({ instance: 'https://social.example.org', token: 'hunter2token' }), delivery(), micropub()]
	});

	const config = await (await kit.fetch(new Request('https://example.com/micropub?q=config', { headers: { Authorization: 'Bearer t' } })))!.json() as { 'syndicate-to': { uid: string; name: string }[] };
	expect(config['syndicate-to']).toEqual([{ uid: 'https://example.com/syndication/mastodon', name: 'Mastodon' }]);

	const created = (await kit.fetch(new Request('https://example.com/micropub', { method: 'POST', headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
		body: JSON.stringify({ type: ['h-entry'], properties: { content: ['Reading https://friend.example.net/post today'], 'mp-syndicate-to': ['https://example.com/syndication/mastodon'] } }) })))!;
	expect(created.status).toBe(202);
	const address = created.headers.get('Location')!;

	// Before the site has deployed the post, nothing is sent and the job stays queued.
	// Scheduled runs just after the post was made: fixed dates stop working once the clock passes them.
	const start = Date.now() + 1000;
	const early = await kit.scheduled(new Date(start));
	expect(early).toEqual([{ plugin: 'delivery', task: 'deliver', status: 'ran', result: { processed: 1, failed: 0 } }]);
	expect(sent).toEqual({});

	live = true;
	// The first attempt backs off for thirty seconds; the next run after that delivers.
	expect((await kit.scheduled(new Date(start + 5 * 60_000)))[0].result).toEqual({ processed: 1, failed: 0 });
	expect(new URLSearchParams(sent.webmention).get('source')).toBe(address);
	expect(new URLSearchParams(sent.webmention).get('target')).toBe('https://friend.example.net/post');
	expect(sent.status).toBe(`Reading https://friend.example.net/post today\n\n${address}`);
	expect(sent.idempotency).toMatch(/^[a-f0-9]{64}$/);
	expect((await postFile()).markdown).toContain('https://social.example.org/@me/1');
});
