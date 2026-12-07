/**
 * An R2 bucket as an Otso blob store. R2 already has what the delivery queue relies on:
 * strong consistency and conditional writes by etag.
 *
 * The bucket is typed by shape, so this package needs no Cloudflare type package, and any
 * object that answers like an R2 bucket (Miniflare's, for tests) works.
 */
import { blobBytes, type BlobHead, type BlobObject, type BlobStore } from '@otso/core';

export interface R2ObjectLike {
	key: string;
	etag: string;
	size: number;
	httpMetadata?: { contentType?: string; cacheControl?: string };
}
export interface R2ObjectBodyLike extends R2ObjectLike {
	text(): Promise<string>;
	json<T = unknown>(): Promise<T>;
	arrayBuffer(): Promise<ArrayBuffer>;
}
export interface R2BucketLike {
	get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectBodyLike | null>;
	head(key: string): Promise<R2ObjectLike | null>;
	put(key: string, value: string | ArrayBuffer | ArrayBufferView | Blob | null, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string }; httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<R2ObjectLike | null>;
	delete(key: string): Promise<void>;
	list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ objects: R2ObjectLike[]; truncated: boolean; cursor?: string }>;
}

function head(object: R2ObjectLike, key: string): BlobHead {
	const { contentType, cacheControl } = object.httpMetadata ?? {};
	return { key, etag: object.etag, size: object.size, ...(contentType ? { contentType } : {}), ...(cacheControl ? { cacheControl } : {}) };
}

/**
 * `prefix` keeps several named stores apart inside one bucket: `r2BlobStore(bucket, 'state/')`.
 * Callers never see the prefix.
 */
export function r2BlobStore(bucket: R2BucketLike, prefix = ''): BlobStore {
	if (prefix && !prefix.endsWith('/')) throw new Error('An R2 prefix must end with /');
	const full = (key: string) => {
		if (!key || key.length > 900) throw new Error('Invalid blob key');
		return prefix + key;
	};
	return {
		async get(key, options): Promise<BlobObject | null> {
			const object = await bucket.get(full(key), options?.range ? { range: options.range } : undefined);
			if (!object) return null;
			return { ...head(object, key), text: () => object.text(), json: <T>() => object.json<T>(), arrayBuffer: () => object.arrayBuffer() };
		},
		async head(key) {
			const object = await bucket.head(full(key));
			return object ? head(object, key) : null;
		},
		async put(key, value, options = {}) {
			const httpMetadata = { ...(options.contentType ? { contentType: options.contentType } : {}), ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}) };
			// R2 wants a body of known length, and a Blob's stream has none, so read it first.
			const body = typeof value === 'string' ? value : await blobBytes(value);
			const written = await bucket.put(full(key), body, { ...(options.onlyIf ? { onlyIf: options.onlyIf } : {}), ...(Object.keys(httpMetadata).length ? { httpMetadata } : {}) });
			return written ? { etag: written.etag } : null;
		},
		async delete(key) { await bucket.delete(full(key)); },
		async list(options = {}) {
			const limit = Math.max(1, Math.min(options.limit ?? 1000, 1000));
			const page = await bucket.list({ prefix: prefix + (options.prefix ?? ''), limit, ...(options.cursor ? { cursor: options.cursor } : {}) });
			return {
				objects: page.objects.map(object => ({ key: object.key.slice(prefix.length), size: object.size, etag: object.etag })),
				truncated: page.truncated,
				...(page.truncated && page.cursor ? { cursor: page.cursor } : {})
			};
		}
	};
}
