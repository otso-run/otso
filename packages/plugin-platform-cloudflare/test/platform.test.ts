import * as runner from 'bun:test';
import { Miniflare } from 'miniflare';
import { definePlugin } from '@otso/core';
import { blobStoreContract } from '@otso/testkit';
import { cloudflareImages, cloudflarePlatform, cloudflareWorker, r2BlobStore, type ImagesBindingLike, type R2BucketLike } from '../src/index';

const { test, expect, afterAll } = runner;

/** Miniflare runs Cloudflare's own R2 implementation locally, so these are R2's real rules. */
const miniflare = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok"); } }', r2Buckets: ['ONE', 'TWO'] });
afterAll(() => miniflare.dispose());
const bucket = async (name = 'ONE') => (await miniflare.getR2Bucket(name)) as unknown as R2BucketLike;
let run = 0;

blobStoreContract(runner, 'R2', async () => r2BlobStore(await bucket(), `run-${++run}/`));
blobStoreContract(runner, 'R2 through the platform', async () => cloudflarePlatform({ bucket: await bucket() }).blob(`store-${++run}`));

test('named stores share one bucket without seeing each other, and a store can have its own', async () => {
	const shared = await bucket(); const own = await bucket('TWO');
	const platform = cloudflarePlatform({ bucket: shared, buckets: { media: own } });
	await platform.blob('state').put('a.json', '{}', { contentType: 'application/json', cacheControl: 'no-store' });
	await platform.blob('media').put('photo.jpg', new Uint8Array([1, 2, 3]));
	expect((await platform.blob('outbox').list()).objects).toEqual([]);
	expect((await platform.blob('state').list()).objects.map(object => object.key)).toEqual(['a.json']);
	expect(await platform.blob('state').head('a.json')).toMatchObject({ key: 'a.json', contentType: 'application/json', cacheControl: 'no-store' });
	expect((await shared.head('state/a.json'))?.size).toBe(2);
	expect((await own.head('photo.jpg'))?.size).toBe(3);
	expect(new Uint8Array(await (await platform.blob('media').get('photo.jpg', { range: { offset: 1, length: 2 } }))!.arrayBuffer())).toEqual(new Uint8Array([2, 3]));
	await platform.blob('state').delete('a.json');
	expect(await platform.blob('state').get('a.json')).toBeNull();
	expect(() => platform.blob('../etc')).toThrow('Invalid store name');
	expect(() => cloudflarePlatform({}).blob('state')).toThrow('No R2 bucket');
});

test('only an explicit production mode sends to the outside world', () => {
	expect(cloudflarePlatform({ mode: 'production' }).mode).toBe('production');
	expect(cloudflarePlatform({ mode: 'dev' }).mode).toBe('dev');
	expect(cloudflarePlatform({}).mode).toBe('preview');
	expect(cloudflarePlatform({ mode: 'Production ' }).mode).toBe('preview');
});

test('photos are re-encoded until they fit', async () => {
	const asked: { width?: number; quality?: number; format: string }[] = [];
	const images: ImagesBindingLike = { input: () => ({ transform: size => ({ output: async format => {
		asked.push({ width: size.width, ...format });
		return { response: () => new Response(new Uint8Array(format.quality! > 70 ? 900 : 300)) };
	} }) }) };
	const resizer = cloudflareImages(images);
	const fitted = await resizer.resize(new ArrayBuffer(2000), { maxBytes: 500, maxWidth: 1600, maxHeight: 1600, type: 'image/jpeg' });
	expect(fitted).toMatchObject({ type: 'image/jpeg' });
	expect(fitted!.bytes.byteLength).toBe(300);
	expect(asked.map(step => step.quality)).toEqual([85, 75, 65]);
	expect(asked[0]).toMatchObject({ width: 1600, format: 'image/jpeg' });
	expect(await resizer.resize(new ArrayBuffer(2000), { maxBytes: 100 })).toBeUndefined();
});

test('a Worker serves plugin routes, falls back for the rest, and runs due tasks from cron', async () => {
	const ran: string[] = [];
	const hello = definePlugin({
		manifest: { id: 'hello', kind: 'endpoint', version: '1.0.0', capabilities: ['blob:state', 'cron'] },
		setup(kit) {
			kit.route('GET', '/hello', async () => Response.json({ mode: kit.mode, stored: await (await kit.blob('state').get('greeting'))?.text() ?? null }));
			kit.task('greet', { everyMinutes: 5 }, async time => { ran.push(time.toISOString()); await kit.blob('state').put('greeting', 'hi'); });
			kit.task('send', { everyMinutes: 5, outbound: true }, () => { ran.push('sent'); });
		}
	});
	let built = 0;
	const shared = r2BlobStore(await bucket(), `worker-${++run}/`);
	const worker = cloudflareWorker<{ MODE: string }>(env => {
		built++;
		return { me: 'https://example.com/', platform: { ...cloudflarePlatform({ mode: env.MODE }), blob: () => shared }, plugins: [hello()] };
	}, { fallback: () => new Response('the site') });
	const waited: Promise<unknown>[] = [];
	const context = { waitUntil: (promise: Promise<unknown>) => { waited.push(promise); } };
	const env = { MODE: 'preview' };
	expect(await (await worker.fetch(new Request('https://example.com/hello'), env, context)).json()).toEqual({ mode: 'preview', stored: null });
	expect(await (await worker.fetch(new Request('https://example.com/about'), env, context)).text()).toBe('the site');
	await worker.scheduled({ scheduledTime: Date.parse('2026-11-06T12:00:00Z') }, env, context);
	await worker.scheduled({ scheduledTime: Date.parse('2026-11-06T12:01:00Z') }, env, context);
	expect(ran).toEqual(['2026-11-06T12:00:00.000Z']);
	expect(waited).toHaveLength(2);
	expect(await (await worker.fetch(new Request('https://example.com/hello'), env, context)).json()).toEqual({ mode: 'preview', stored: 'hi' });
	expect(built).toBe(1);
	expect((await cloudflareWorker(() => ({ me: 'https://example.com/', platform: cloudflarePlatform({}), plugins: [] })).fetch(new Request('https://example.com/x'), {}, context)).status).toBe(404);
});
