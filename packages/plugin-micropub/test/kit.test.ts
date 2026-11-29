import { expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKit, memoryPlatform, type SavedPost } from '@otso/core';
import { introspectionAuth } from '@otso/plugin-auth-introspection';
import { markdownPreset } from '@otso/plugin-preset-markdown';
import { filesStore } from '@otso/plugin-store-files';
import { micropub } from '../src/index';

/** The whole stack as a host would mount it: only the token check leaves the kit, and it is faked. */
async function site(scope = 'create update delete media') {
	const dir = await mkdtemp(join(tmpdir(), 'otso-kit-'));
	const platform = memoryPlatform();
	const saved: SavedPost[] = [];
	const kit = await createKit({
		me: 'https://example.com/', timeZone: 'America/Toronto', platform,
		plugins: [markdownPreset(), introspectionAuth({ endpoint: 'https://auth.example/introspect' }), filesStore({ dir }), micropub()],
		fetch: (async (url: string) => url === 'https://auth.example/introspect' ? Response.json({ active: true, me: 'https://example.com/', scope }) : new Response(null, { status: 404 })) as typeof fetch
	});
	const call = (path: string, init: RequestInit = {}) => kit.fetch(new Request(`https://example.com${path}`, { ...init, headers: { Authorization: 'Bearer token', ...init.headers } }));
	return { kit, dir, platform, saved, call };
}

test('a Micropub client can create, read and edit a post kept as a file', async () => {
	const { dir, call } = await site();
	const created = (await call('/micropub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: ['h-entry'], properties: { content: ['Hello from the kit'], category: ['test'] } }) }))!;
	// 202: the file is saved, and the site's own build publishes it.
	expect(created.status).toBe(202);
	const location = created.headers.get('Location')!;
	expect(location).toMatch(/^https:\/\/example\.com\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/$/);

	const [name] = await readdir(join(dir, 'notes'));
	expect(await readFile(join(dir, 'notes', name), 'utf8')).toContain('Hello from the kit');

	const source = (await call(`/micropub?q=source&url=${encodeURIComponent(location)}`))!;
	expect((await source.json() as { properties: { content: string[] } }).properties.content).toEqual(['Hello from the kit']);

	const updated = (await call('/micropub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'update', url: location, replace: { content: ['Edited'] } }) }))!;
	expect([200, 204]).toContain(updated.status);
	expect(await readFile(join(dir, 'notes', name), 'utf8')).toContain('Edited');

	const config = await (await call('/micropub?q=config'))!.json() as { 'media-endpoint': string };
	expect(config['media-endpoint']).toBe('https://example.com/micropub/media');
});

test('uploads go to the media store and are served back from the site', async () => {
	const { call, kit } = await site();
	const form = new FormData();
	form.set('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0])], 'photo.jpg', { type: 'image/jpeg' }));
	const uploaded = (await call('/micropub/media', { method: 'POST', body: form }))!;
	expect(uploaded.status).toBe(201);
	const url = new URL(uploaded.headers.get('Location')!);
	expect(url.pathname).toStartWith('/media/');
	const served = (await kit.fetch(new Request(url)))!;
	expect(served.status).toBe(200);
	expect(served.headers.get('Content-Type')).toBe('image/jpeg');
});

test('without an auth or store plugin the endpoint says it is not set up', async () => {
	const kit = await createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [micropub()] });
	const response = (await kit.fetch(new Request('https://example.com/micropub?q=config', { headers: { Authorization: 'Bearer token' } })))!;
	expect(response.status).toBe(503);
	expect(await kit.fetch(new Request('https://example.com/other'))).toBeUndefined();
});

test('a token without the create scope is refused', async () => {
	const { call } = await site('media');
	const response = (await call('/micropub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: ['h-entry'], properties: { content: ['no'] } }) }))!;
	expect(response.status).toBe(403);
});
