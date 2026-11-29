import { describe, expect, test } from 'bun:test';
import { createKit, defineSlot, definePlugin, KitConfigError, ManifestError, manifestErrors, manifestJsonSchema, memoryPlatform, type PluginManifest } from '../src/index';

const manifest = (extra: Partial<PluginManifest> = {}): PluginManifest => ({ id: 'hello', kind: 'endpoint', version: '1.0.0', capabilities: [], ...extra });
const me = 'https://example.com/';

describe('plugin manifest', () => {
	test('accepts the documented shape and names each problem', () => {
		expect(manifestErrors({ id: 'syndicate-bluesky', kind: 'syndicator', version: '1.0.0', capabilities: ['net:bsky.social', 'secrets:read', 'posts:read'], settings: { handle: { type: 'string', title: 'Bluesky handle' } }, provides: { syndicateTo: ['bluesky'] } })).toEqual([]);
		expect(manifestErrors({ id: 'Bad Id', kind: 'widget', version: '1', capabilities: ['root'], extra: 1 })).toEqual([
			'id must be lowercase letters, digits and hyphens',
			'kind must be one of source, projection, store, platform, preset, endpoint, syndicator, importer, notifier, auth, app-feature',
			'version must be a semantic version such as 1.0.0',
			'unknown capability: root',
			'unknown field: extra'
		]);
		expect(manifestErrors(manifest({ settings: { token: { type: 'secret', title: 'Token', default: 'x' } } }))).toEqual(['setting token is a secret and cannot have a default']);
	});
	test('publishes a JSON Schema for other languages', () => {
		const schema = manifestJsonSchema() as { required: string[]; properties: Record<string, unknown> };
		expect(schema.required).toEqual(['id', 'kind', 'version', 'capabilities']);
		expect(Object.keys(schema.properties)).toEqual(['id', 'kind', 'version', 'name', 'description', 'capabilities', 'settings', 'provides']);
	});
	test('definePlugin refuses an invalid manifest', () => {
		expect(() => definePlugin({ manifest: manifest({ id: 'NOPE' }), setup() {} })).toThrow(ManifestError);
	});
});

describe('kit', () => {
	test('routes requests to plugins and leaves other paths to the host', async () => {
		const hello = definePlugin<{ greeting: string }>({
			manifest: manifest({ settings: { greeting: { type: 'string', title: 'Greeting', default: 'hi' } } }),
			setup(kit) {
				kit.route('GET', '/hello', () => new Response(kit.settings.greeting));
				kit.route(['GET', 'POST'], '/files/*', (_request, route) => new Response(route.rest));
			}
		});
		const kit = await createKit({ me, platform: memoryPlatform(), plugins: [hello({ greeting: 'hei' })] });
		expect(await (await kit.fetch(new Request('https://example.com/hello')))!.text()).toBe('hei');
		expect(await (await kit.fetch(new Request('https://example.com/files/a/b.jpg')))!.text()).toBe('a/b.jpg');
		expect(await kit.fetch(new Request('https://example.com/about'))).toBeUndefined();
		const refused = await kit.fetch(new Request('https://example.com/hello', { method: 'DELETE' }));
		expect(refused!.status).toBe(405);
		expect(refused!.headers.get('Allow')).toBe('GET');
	});
	test('checks settings against the manifest, and shows secrets only as set', async () => {
		const plugin = definePlugin({ manifest: manifest({ settings: { token: { type: 'secret', title: 'Token' }, instance: { type: 'url', title: 'Instance' } } }), setup() {} });
		await expect(createKit({ me, platform: memoryPlatform(), plugins: [plugin({ instance: 'nope', tokn: 'x' })] })).rejects.toThrow('unknown setting: tokn; token is required (Token); instance must be a URL');
		const kit = await createKit({ me, platform: memoryPlatform(), plugins: [plugin({ token: 'hunter2', instance: 'https://social.example' })] });
		expect(kit.describe()[0].settings).toEqual({ token: { set: true }, instance: 'https://social.example' });
		expect(JSON.stringify(kit.describe())).not.toContain('hunter2');
	});
	test('refuses storage and network hosts the manifest did not declare', async () => {
		let context: any;
		const plugin = definePlugin({ manifest: manifest({ capabilities: ['blob:state', 'net:api.example', 'net:*.social.example'] }), setup(kit) { context = kit; } });
		const calls: string[] = [];
		await createKit({ me, platform: memoryPlatform(), plugins: [plugin()], fetch: (async (url: string) => { calls.push(url); return new Response('ok'); }) as typeof fetch });
		expect(() => context.blob('media')).toThrow('did not declare blob:media');
		await context.blob('state').put('k', 'v');
		await context.fetch('https://api.example/x');
		await context.fetch('https://a.social.example/y');
		await expect(context.fetch('https://evil.example/z')).rejects.toThrow('did not declare net:evil.example');
		expect(calls).toEqual(['https://api.example/x', 'https://a.social.example/y']);
	});
	test('plugins find each other through slots, and a single slot takes one provider', async () => {
		const STORE = defineSlot<string>('test-store');
		const MANY = defineSlot<string>('test-many', { multiple: true });
		const a = definePlugin({ manifest: manifest({ id: 'a' }), setup(kit) { kit.provide(STORE, 'from a'); kit.provide(MANY, 'a'); } });
		const b = definePlugin({ manifest: manifest({ id: 'b' }), setup(kit) { kit.provide(MANY, 'b'); kit.route('GET', '/who', () => new Response(kit.use(STORE))); } });
		const c = definePlugin({ manifest: manifest({ id: 'c' }), setup(kit) { kit.provide(STORE, 'from c'); } });
		// b is listed before a: services are looked up when a request arrives, not during setup.
		const kit = await createKit({ me, platform: memoryPlatform(), plugins: [b(), a()] });
		expect(await (await kit.fetch(new Request('https://example.com/who')))!.text()).toBe('from a');
		expect(kit.all(MANY)).toEqual(['b', 'a']);
		await expect(createKit({ me, platform: memoryPlatform(), plugins: [a(), c()] })).rejects.toThrow('Plugins a and c both provide test-store');
		await expect(createKit({ me, platform: memoryPlatform(), plugins: [a(), a()] })).rejects.toThrow('listed twice');
	});
	test('events reach every listener, and a failing listener does not fail the caller', async () => {
		const seen: unknown[] = [];
		const errors: unknown[] = [];
		const plugin = definePlugin({ manifest: manifest(), setup(kit) {
			kit.on('post.created', () => { throw new Error('boom'); });
			kit.on('post.created', payload => { seen.push(payload); });
		} });
		const kit = await createKit({ me, platform: memoryPlatform(), plugins: [plugin()], onError: (error, where) => errors.push([String(error), where]) });
		await kit.emit('post.created', { url: 'https://example.com/1' });
		expect(seen).toEqual([{ url: 'https://example.com/1' }]);
		expect(errors).toEqual([['Error: boom', { plugin: 'hello', event: 'post.created' }]]);
	});
	test('runs each task no more often than it asks, once across overlapping runs', async () => {
		let fast = 0, slow = 0;
		const plugin = definePlugin({ manifest: manifest(), setup(kit) {
			kit.task('fast', { everyMinutes: 5 }, () => ++fast);
			kit.task('slow', { everyMinutes: 60 }, () => { slow++; throw new TypeError('secret detail'); });
		} });
		const kit = await createKit({ me, platform: memoryPlatform(), plugins: [plugin()] });
		const at = (minutes: number) => new Date(Date.UTC(2026, 10, 6, 12, minutes));
		expect(await kit.scheduled(at(0))).toEqual([{ plugin: 'hello', task: 'fast', status: 'ran', result: 1 }, { plugin: 'hello', task: 'slow', status: 'failed', error: 'TypeError' }]);
		expect((await kit.scheduled(at(3))).map(report => report.status)).toEqual(['not-due', 'not-due']);
		const [one, two] = await Promise.all([kit.scheduled(at(5)), kit.scheduled(at(5))]);
		expect([one[0].status, two[0].status].sort()).toEqual(['not-due', 'ran']);
		expect(fast).toBe(2);
		expect(slow).toBe(1);
	});
	test('outbound tasks never run outside production', async () => {
		let sent = 0;
		const plugin = definePlugin({ manifest: manifest(), setup(kit) { kit.task('send', { everyMinutes: 5, outbound: true }, () => ++sent); } });
		const preview = await createKit({ me, platform: memoryPlatform({ mode: 'preview' }), plugins: [plugin()] });
		expect(await preview.scheduled()).toEqual([{ plugin: 'hello', task: 'send', status: 'skipped' }]);
		expect(sent).toBe(0);
	});
	test('needs an https origin and a real time zone', async () => {
		await expect(createKit({ me: 'http://example.com/', platform: memoryPlatform(), plugins: [] })).rejects.toThrow(KitConfigError);
		await expect(createKit({ me: 'https://example.com/blog/', platform: memoryPlatform(), plugins: [] })).rejects.toThrow(KitConfigError);
		await expect(createKit({ me, timeZone: 'Mars/Olympus', platform: memoryPlatform(), plugins: [] })).rejects.toThrow('Unknown time zone');
	});
});

test('the published JSON Schema matches the code', async () => {
	expect(await Bun.file(new URL('../../../specs/protocols/plugin-manifest.schema.json', import.meta.url)).json()).toEqual(manifestJsonSchema());
});
