/**
 * What a host gives plugins: named blob stores with conditional writes, and a run mode.
 *
 * Plugins never import a host's own bindings (an R2 bucket, a file handle). They ask the
 * platform for a `BlobStore` by name, which is what lets the same plugin run on Cloudflare,
 * on Node or in a test.
 */

export type BlobBody = string | ArrayBuffer | Uint8Array | Blob;

export interface BlobHead {
	key: string;
	/** Changes whenever the stored bytes change. Opaque to callers. */
	etag: string;
	size: number;
	contentType?: string;
	cacheControl?: string;
}

export interface BlobObject extends BlobHead {
	text(): Promise<string>;
	json<T = unknown>(): Promise<T>;
	arrayBuffer(): Promise<ArrayBuffer>;
}

export interface BlobPutOptions {
	/**
	 * Write only if the stored object still has this etag (`etagMatches`), or only if no
	 * object is stored yet (`etagDoesNotMatch: '*'`). A refused write returns null.
	 */
	onlyIf?: { etagMatches?: string; etagDoesNotMatch?: '*' };
	contentType?: string;
	cacheControl?: string;
}

export interface BlobListOptions { prefix?: string; limit?: number; cursor?: string }
export interface BlobListResult { objects: { key: string; size: number; etag: string }[]; truncated: boolean; cursor?: string }

export interface BlobStore {
	get(key: string, options?: { range?: { offset: number; length: number } }): Promise<BlobObject | null>;
	head(key: string): Promise<BlobHead | null>;
	/** Returns the new etag, or null when `onlyIf` refused the write. */
	put(key: string, value: BlobBody, options?: BlobPutOptions): Promise<{ etag: string } | null>;
	delete(key: string): Promise<void>;
	/** Keys in ascending order. Pass `cursor` from a truncated page to continue. */
	list(options?: BlobListOptions): Promise<BlobListResult>;
}

/** Fits photos to a network's size limit. Optional: without it, oversized photos are refused. */
export interface ImageResizer {
	resize(bytes: ArrayBuffer, options: { maxBytes: number; maxWidth?: number; maxHeight?: number; type?: string }): Promise<{ bytes: ArrayBuffer; type: string; width?: number; height?: number } | undefined>;
}

/**
 * `production` sends to the outside world. `preview` and `dev` serve requests but never
 * run outbound tasks, so a branch preview cannot post socially or send Webmentions.
 */
export type PlatformMode = 'production' | 'preview' | 'dev';

export interface Platform {
	name: string;
	mode: PlatformMode;
	blob(name: string): BlobStore;
	images?: ImageResizer;
	/** Keeps the host alive until the promise settles, where the host needs telling. */
	waitUntil?(promise: Promise<unknown>): void;
}

export async function blobBytes(value: BlobBody): Promise<Uint8Array> {
	if (typeof value === 'string') return new TextEncoder().encode(value);
	if (value instanceof Uint8Array) return new Uint8Array(value);
	if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
	return new Uint8Array(await value.arrayBuffer());
}

export function blobObject(head: BlobHead, bytes: Uint8Array): BlobObject {
	return {
		...head,
		text: async () => new TextDecoder().decode(bytes),
		json: async <T>() => JSON.parse(new TextDecoder().decode(bytes)) as T,
		arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
	};
}

/** A blob store held in memory: for tests, and for `dev` runs that should leave nothing behind. */
export function memoryBlobStore(): BlobStore & { keys(): string[] } {
	const objects = new Map<string, { head: BlobHead; bytes: Uint8Array }>();
	let version = 0;
	return {
		keys: () => [...objects.keys()].sort(),
		async get(key, options) {
			const stored = objects.get(key);
			if (!stored) return null;
			const bytes = options?.range ? stored.bytes.slice(options.range.offset, options.range.offset + options.range.length) : stored.bytes;
			return blobObject(stored.head, bytes);
		},
		async head(key) { return objects.get(key)?.head ?? null; },
		async put(key, value, options = {}) {
			const current = objects.get(key);
			if (options.onlyIf?.etagMatches !== undefined && current?.head.etag !== options.onlyIf.etagMatches) return null;
			if (options.onlyIf?.etagDoesNotMatch === '*' && current) return null;
			const bytes = await blobBytes(value);
			// Checked again after the await, so two concurrent conditional writes cannot both win.
			const latest = objects.get(key);
			if (options.onlyIf?.etagMatches !== undefined && latest?.head.etag !== options.onlyIf.etagMatches) return null;
			if (options.onlyIf?.etagDoesNotMatch === '*' && latest) return null;
			const etag = `m${++version}`;
			objects.set(key, { head: { key, etag, size: bytes.byteLength, ...(options.contentType ? { contentType: options.contentType } : {}), ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}) }, bytes });
			return { etag };
		},
		async delete(key) { objects.delete(key); },
		async list(options = {}) {
			const limit = Math.max(1, Math.min(options.limit ?? 1000, 1000));
			const keys = [...objects.keys()].filter(key => key.startsWith(options.prefix ?? '')).sort().filter(key => !options.cursor || key > options.cursor);
			const page = keys.slice(0, limit);
			const truncated = keys.length > page.length;
			return { objects: page.map(key => ({ key, size: objects.get(key)!.head.size, etag: objects.get(key)!.head.etag })), truncated, ...(truncated ? { cursor: page.at(-1) } : {}) };
		}
	};
}

/** A platform held in memory. Each named store is created on first use. */
export function memoryPlatform(options: { mode?: PlatformMode; images?: ImageResizer } = {}): Platform & { stores: Map<string, ReturnType<typeof memoryBlobStore>> } {
	const stores = new Map<string, ReturnType<typeof memoryBlobStore>>();
	return {
		name: 'memory', mode: options.mode ?? 'production', stores, images: options.images,
		blob(name) {
			let store = stores.get(name);
			if (!store) { store = memoryBlobStore(); stores.set(name, store); }
			return store;
		}
	};
}
