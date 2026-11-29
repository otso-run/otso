/**
 * The Otso platform for Cloudflare Workers.
 *
 *   export default cloudflareWorker(env => ({
 *     me: 'https://example.com/',
 *     platform: cloudflarePlatform({ bucket: env.OTSO, images: env.IMAGES, mode: env.OTSO_MODE }),
 *     plugins: [...]
 *   }));
 *
 * Bindings come from the Worker's own `env`, so bucket names, tokens and the site's address
 * stay in the Worker's configuration and secrets, never in a plugin.
 */
import { createKit, type BlobStore, type Kit, type KitConfig, type Platform, type PlatformMode } from '@otso/core';
import { cloudflareImages, type ImagesBindingLike } from './images';
import { r2BlobStore, type R2BucketLike } from './r2';

export { r2BlobStore, type R2BucketLike, type R2ObjectLike, type R2ObjectBodyLike } from './r2';
export { cloudflareImages, type ImagesBindingLike } from './images';

export interface CloudflarePlatformOptions {
	/** One bucket for every store a plugin asks for; each gets its own folder, such as `state/`. */
	bucket?: R2BucketLike;
	/** A bucket of its own for some stores, by name: `{ media: env.MEDIA }`. Keys are not prefixed. */
	buckets?: Record<string, R2BucketLike>;
	/** The Cloudflare Images binding. Without it, photos too large for a network are refused. */
	images?: ImagesBindingLike;
	/**
	 * `production` sends posts, Webmentions and pings. Anything else, or leaving it out, is
	 * `preview`, so a preview deployment never sends anything unless you say so.
	 */
	mode?: PlatformMode | string;
	/** The Worker's execution context, so work can finish after the response is sent. */
	context?: { waitUntil(promise: Promise<unknown>): void };
}

const STORE_NAME = /^[a-z0-9][a-z0-9-]*$/;

export function cloudflarePlatform(options: CloudflarePlatformOptions): Platform {
	const stores = new Map<string, BlobStore>();
	const mode: PlatformMode = options.mode === 'production' || options.mode === 'dev' ? options.mode : 'preview';
	return {
		name: 'cloudflare', mode,
		...(options.images ? { images: cloudflareImages(options.images) } : {}),
		...(options.context ? { waitUntil: (promise: Promise<unknown>) => options.context!.waitUntil(promise) } : {}),
		blob(name) {
			let store = stores.get(name);
			if (store) return store;
			if (!STORE_NAME.test(name)) throw new Error(`Invalid store name: ${name}`);
			const own = options.buckets && Object.hasOwn(options.buckets, name) ? options.buckets[name] : undefined;
			if (own) store = r2BlobStore(own);
			else if (options.bucket) store = r2BlobStore(options.bucket, `${name}/`);
			else throw new Error(`No R2 bucket is bound for the ${name} store`);
			stores.set(name, store);
			return store;
		}
	};
}

export interface WorkerContext { waitUntil(promise: Promise<unknown>): void }
export interface WorkerOptions<Env> {
	/** Serves what no plugin does: the rest of your site, or static assets. 404 without it. */
	fallback?(request: Request, env: Env, context: WorkerContext): Response | Promise<Response>;
	/** Told about a failed scheduled task, by plugin and task name. */
	onTaskFailure?(report: { plugin: string; task: string; error?: string }): void;
}

/**
 * A Worker's `fetch` and `scheduled` handlers around a kit. The kit is built once per
 * isolate from the first request's `env`; give the Worker a cron trigger (every five
 * minutes suits the built-in plugins) and each plugin's tasks run when due.
 */
export function cloudflareWorker<Env = Record<string, unknown>>(configure: (env: Env) => KitConfig | Promise<KitConfig>, options: WorkerOptions<Env> = {}) {
	let ready: Promise<Kit> | undefined;
	const kit = (env: Env) => {
		ready ??= Promise.resolve(configure(env)).then(createKit);
		// A failed start is tried again on the next request, not kept for the isolate's life.
		ready.catch(() => { ready = undefined; });
		return ready;
	};
	return {
		async fetch(request: Request, env: Env, context: WorkerContext): Promise<Response> {
			const response = await (await kit(env)).fetch(request);
			if (response) return response;
			return options.fallback ? options.fallback(request, env, context) : new Response('Not found', { status: 404 });
		},
		async scheduled(controller: { scheduledTime: number }, env: Env, context: WorkerContext): Promise<void> {
			const run = (await kit(env)).scheduled(new Date(controller.scheduledTime)).then(reports => {
				for (const report of reports) if (report.status === 'failed') options.onTaskFailure?.(report);
			});
			context.waitUntil(run);
			await run;
		}
	};
}
