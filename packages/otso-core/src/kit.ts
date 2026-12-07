/**
 * The plugin host. A kit is a function, not a server:
 *
 *   const kit = createKit({ me, platform, plugins: [...] });
 *   kit.fetch(request)    → a Response, or undefined when the path is not a plugin's
 *   kit.scheduled(time)   → runs the plugin tasks that are due
 *
 * A framework or a bare Worker mounts it. Plugins register routes, tasks, event
 * listeners and services in `setup`, and find each other through slots, never by import.
 */
import { allowsHost, assertManifest, describeSettings, resolveSettings, type PluginManifest } from './manifest';
import type { BlobStore, Platform, PlatformMode } from './platform';

export type RouteHandler = (request: Request, route: { url: URL; rest: string }) => Response | Promise<Response>;
export type TaskRun = (time: Date) => unknown | Promise<unknown>;
export interface TaskOptions {
	/** Run at most this often. The host's cron decides how fine the schedule can be. */
	everyMinutes: number;
	/** Sends to the outside world (posts, Webmentions, pings). Never run outside production. */
	outbound?: boolean;
}
export interface TaskReport {
	plugin: string;
	task: string;
	status: 'ran' | 'not-due' | 'skipped' | 'failed';
	/** Whatever the task returned, for the host's logs. */
	result?: unknown;
	/** The error's name only: messages can carry URLs or provider text. */
	error?: string;
}

/** A named place where plugins leave services for each other, such as the content store. */
export interface Slot<T> { readonly name: string; readonly multiple: boolean; readonly __type?: T }
export function defineSlot<T>(name: string, options: { multiple?: boolean } = {}): Slot<T> {
	return { name, multiple: options.multiple ?? false };
}

export interface PluginContext<Settings = Record<string, unknown>> {
	/** The site's profile URL, such as https://example.com/. */
	readonly me: string;
	/** The site's origin, without a trailing slash. */
	readonly origin: string;
	/** IANA time zone used for new posts' local timestamps. */
	readonly timeZone: string;
	readonly mode: PlatformMode;
	readonly manifest: PluginManifest;
	readonly settings: Settings;
	readonly platform: Platform;
	/** A named blob store. The manifest must declare `blob:<name>`. */
	blob(name: string): BlobStore;
	/** `fetch`, limited to the hosts the manifest declares with `net:`. */
	fetch(url: string, init?: RequestInit): Promise<Response>;
	/** Serve a path. A path ending in `/*` matches everything under it. */
	route(method: string | string[], path: string, handler: RouteHandler): void;
	task(name: string, options: TaskOptions, run: TaskRun): void;
	on<T = unknown>(event: string, handler: (payload: T) => unknown | Promise<unknown>): void;
	/** Tell listeners something happened. A failing listener never fails the caller. */
	emit(event: string, payload: unknown): Promise<void>;
	provide<T>(slot: Slot<T>, value: T): void;
	/** The one service in a slot, if a plugin provided it. Read at call time, not in `setup`. */
	use<T>(slot: Slot<T>): T | undefined;
	/** Every service in a slot, in plugin order. */
	all<T>(slot: Slot<T>): T[];
}

export interface PluginDefinition<Settings = Record<string, unknown>> {
	manifest: PluginManifest;
	setup(context: PluginContext<Settings>): void | Promise<void>;
}
/** A plugin with its settings, ready to hand to `createKit`. */
export interface PluginInstance { definition: PluginDefinition<any>; settings: Record<string, unknown> }
export type Plugin<Settings> = ((settings?: Partial<Settings> & Record<string, unknown>) => PluginInstance) & { manifest: PluginManifest };

/**
 * Declare a plugin. The result is a function that takes the plugin's settings:
 *
 *   export default definePlugin({ manifest, setup(kit) { kit.route('GET', '/hello', ...) } });
 *   createKit({ ..., plugins: [hello({ greeting: 'hi' })] });
 */
export function definePlugin<Settings = Record<string, unknown>>(definition: PluginDefinition<Settings>): Plugin<Settings> {
	assertManifest(definition.manifest);
	const plugin = (settings: Record<string, unknown> = {}) => ({ definition, settings });
	return Object.assign(plugin, { manifest: definition.manifest }) as Plugin<Settings>;
}

export interface KitConfig {
	/** The site's profile URL: an https origin with the path `/`. */
	me: string;
	timeZone?: string;
	platform: Platform;
	plugins: PluginInstance[];
	/** Replaces global `fetch`, for tests. */
	fetch?: typeof fetch;
	/** Told about task and listener failures, with the real error. */
	onError?(error: unknown, where: { plugin: string; task?: string; event?: string }): void;
}

export interface Kit {
	readonly me: string;
	/** Undefined when no plugin serves the path, so the host's own router can take it. */
	fetch(request: Request): Promise<Response | undefined>;
	scheduled(time?: Date): Promise<TaskReport[]>;
	/** Every plugin's manifest with its settings; secrets are shown only as set or not. */
	describe(): { manifest: PluginManifest; settings: Record<string, unknown> }[];
	use<T>(slot: Slot<T>): T | undefined;
	all<T>(slot: Slot<T>): T[];
	emit(event: string, payload: unknown): Promise<void>;
}

export class KitConfigError extends Error {
	constructor(message: string) { super(message); this.name = 'KitConfigError'; }
}

function siteUrl(value: string): URL {
	let url: URL;
	try { url = new URL(value); } catch { throw new KitConfigError('me must be a URL'); }
	if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.port || url.pathname !== '/') throw new KitConfigError('me must be an https origin with the path /, such as https://example.com/');
	return url;
}

function validTimeZone(value: string): string {
	try { new Intl.DateTimeFormat('en', { timeZone: value }); return value; } catch { throw new KitConfigError(`Unknown time zone: ${value}`); }
}

interface Route { plugin: string; methods: Set<string>; path: string; prefix: boolean; handler: RouteHandler }
interface Task { plugin: string; name: string; options: TaskOptions; run: TaskRun }

const TASK_STATE = 'kit';

export async function createKit(config: KitConfig): Promise<Kit> {
	const site = siteUrl(config.me);
	const timeZone = validTimeZone(config.timeZone ?? 'UTC');
	const routes: Route[] = [];
	const tasks: Task[] = [];
	const listeners = new Map<string, { plugin: string; handler: (payload: unknown) => unknown }[]>();
	const slots = new Map<string, { plugin: string; value: unknown }[]>();
	const described: { manifest: PluginManifest; settings: Record<string, unknown> }[] = [];
	const baseFetch = config.fetch ?? fetch;

	const use = <T>(slot: Slot<T>): T | undefined => slots.get(slot.name)?.[0]?.value as T | undefined;
	const all = <T>(slot: Slot<T>): T[] => (slots.get(slot.name) ?? []).map(entry => entry.value as T);
	async function emit(event: string, payload: unknown): Promise<void> {
		for (const listener of listeners.get(event) ?? []) {
			try { await listener.handler(payload); }
			catch (error) { config.onError?.(error, { plugin: listener.plugin, event }); }
		}
	}

	const seen = new Set<string>();
	for (const { definition, settings: given } of config.plugins) {
		const manifest = definition.manifest;
		assertManifest(manifest);
		if (seen.has(manifest.id)) throw new KitConfigError(`Plugin ${manifest.id} is listed twice`);
		seen.add(manifest.id);
		const settings = resolveSettings(manifest, given);
		described.push({ manifest, settings: describeSettings(manifest, settings) });
		const context: PluginContext = {
			me: site.href, origin: site.origin, timeZone, mode: config.platform.mode, manifest, settings, platform: config.platform,
			blob(name) {
				if (!manifest.capabilities.includes(`blob:${name}`)) throw new KitConfigError(`Plugin ${manifest.id} did not declare blob:${name}`);
				return config.platform.blob(name);
			},
			fetch(url, init) {
				let host: string;
				try { host = new URL(url).hostname; } catch { return Promise.reject(new TypeError('Invalid URL')); }
				if (!allowsHost(manifest, host)) return Promise.reject(new KitConfigError(`Plugin ${manifest.id} did not declare net:${host}`));
				return baseFetch(url, init);
			},
			route(method, path, handler) {
				if (!path.startsWith('/')) throw new KitConfigError(`Route ${path} must start with /`);
				const prefix = path.endsWith('/*');
				const base = prefix ? path.slice(0, -1) : path;
				const methods = new Set((Array.isArray(method) ? method : [method]).map(name => name.toUpperCase()));
				for (const other of routes) if (other.path === base && other.prefix === prefix && [...methods].some(name => other.methods.has(name))) throw new KitConfigError(`Plugins ${other.plugin} and ${manifest.id} both serve ${path}`);
				routes.push({ plugin: manifest.id, methods, path: base, prefix, handler });
			},
			task(name, options, run) {
				if (!Number.isFinite(options.everyMinutes) || options.everyMinutes < 1) throw new KitConfigError(`Task ${name} needs everyMinutes of at least 1`);
				if (tasks.some(task => task.plugin === manifest.id && task.name === name)) throw new KitConfigError(`Plugin ${manifest.id} registered the task ${name} twice`);
				tasks.push({ plugin: manifest.id, name, options, run });
			},
			on(event, handler) {
				const list = listeners.get(event) ?? [];
				list.push({ plugin: manifest.id, handler: handler as (payload: unknown) => unknown });
				listeners.set(event, list);
			},
			emit,
			provide(slot, value) {
				const list = slots.get(slot.name) ?? [];
				if (!slot.multiple && list.length) throw new KitConfigError(`Plugins ${list[0].plugin} and ${manifest.id} both provide ${slot.name}; keep one`);
				list.push({ plugin: manifest.id, value });
				slots.set(slot.name, list);
			},
			use, all
		};
		await definition.setup(context);
	}
	// Exact paths win over prefixes, and longer prefixes over shorter ones.
	routes.sort((a, b) => Number(a.prefix) - Number(b.prefix) || b.path.length - a.path.length);

	return {
		me: site.href,
		use, all, emit,
		describe: () => structuredClone(described),
		async fetch(request) {
			const url = new URL(request.url);
			const matches = routes.filter(route => route.prefix ? url.pathname.startsWith(route.path) : url.pathname === route.path || url.pathname === `${route.path}/`);
			if (!matches.length) return undefined;
			const route = matches.find(candidate => candidate.methods.has(request.method)) ?? (request.method === 'HEAD' ? matches.find(candidate => candidate.methods.has('GET')) : undefined);
			if (!route) return new Response(null, { status: 405, headers: { Allow: [...new Set(matches.flatMap(candidate => [...candidate.methods]))].join(', ') } });
			return route.handler(request, { url, rest: route.prefix ? url.pathname.slice(route.path.length) : '' });
		},
		async scheduled(time = new Date()) {
			const state = config.platform.blob(TASK_STATE);
			const reports: TaskReport[] = [];
			for (const task of tasks) {
				const report = (status: TaskReport['status'], extra: Partial<TaskReport> = {}) => { reports.push({ plugin: task.plugin, task: task.name, status, ...extra }); };
				if (task.options.outbound && config.platform.mode !== 'production') { report('skipped'); continue; }
				const key = `tasks/${task.plugin}/${task.name}.json`;
				try {
					const stored = await state.get(key);
					const last = stored ? (await stored.json<{ ranAt?: number }>()).ranAt ?? 0 : 0;
					// Half a minute of slack, so a cron that fires a little early still counts.
					if (time.getTime() - last < task.options.everyMinutes * 60_000 - 30_000) { report('not-due'); continue; }
					// The claim is a conditional write, so two overlapping cron runs cannot both take it.
					const claimed = await state.put(key, JSON.stringify({ ranAt: time.getTime() }), { onlyIf: stored ? { etagMatches: stored.etag } : { etagDoesNotMatch: '*' } });
					if (!claimed) { report('not-due'); continue; }
				} catch (error) {
					config.onError?.(error, { plugin: task.plugin, task: task.name });
					report('failed', { error: error instanceof Error ? error.name : 'Error' });
					continue;
				}
				try { report('ran', { result: await task.run(time) }); }
				catch (error) {
					config.onError?.(error, { plugin: task.plugin, task: task.name });
					report('failed', { error: error instanceof Error ? error.name : 'Error' });
				}
			}
			return reports;
		}
	};
}
