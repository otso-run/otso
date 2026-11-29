/**
 * A platform for Node and Bun: blobs are files under one data folder.
 * Meant for one process on one machine (a home server, a container, local development).
 * Conditional writes are serialized inside the process, so do not point two processes at
 * the same folder.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { blobBytes, blobObject, type BlobHead, type BlobStore, type ImageResizer, type Platform, type PlatformMode } from './platform';

interface Meta { etag: string; contentType?: string; cacheControl?: string }

function safeKey(key: string): string {
	if (!key || key.length > 900 || key.startsWith('/') || key.includes('\\') || key.includes('\0') || key.split('/').some(part => !part || part === '.' || part === '..' || part.endsWith('.meta~'))) throw new Error('Invalid blob key');
	return key;
}

export function fileBlobStore(root: string): BlobStore {
	const locks = new Map<string, Promise<unknown>>();
	/** One write at a time per key, so a conditional write sees the result of the one before it. */
	function locked<T>(key: string, run: () => Promise<T>): Promise<T> {
		const next = (locks.get(key) ?? Promise.resolve()).then(run, run);
		const settled = next.catch(() => undefined);
		locks.set(key, settled);
		void settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
		return next;
	}
	const file = (key: string) => join(root, ...safeKey(key).split('/'));
	const metaFile = (key: string) => `${file(key)}.meta~`;
	async function head(key: string): Promise<BlobHead | null> {
		try {
			const [info, meta] = await Promise.all([stat(file(key)), readFile(metaFile(key), 'utf8')]);
			if (!info.isFile()) return null;
			const { etag, contentType, cacheControl } = JSON.parse(meta) as Meta;
			return { key, etag, size: info.size, ...(contentType ? { contentType } : {}), ...(cacheControl ? { cacheControl } : {}) };
		} catch { return null; }
	}
	async function walk(dir: string, prefix: string, found: string[]): Promise<void> {
		let entries;
		try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			if (entry.isDirectory()) await walk(join(dir, entry.name), `${prefix}${entry.name}/`, found);
			else if (entry.isFile() && !entry.name.endsWith('.meta~') && !entry.name.endsWith('.tmp~')) found.push(prefix + entry.name);
		}
	}
	return {
		head,
		async get(key, options) {
			const found = await head(key);
			if (!found) return null;
			let bytes: Uint8Array;
			try { bytes = new Uint8Array(await readFile(file(key))); } catch { return null; }
			if (options?.range) bytes = bytes.slice(options.range.offset, options.range.offset + options.range.length);
			return blobObject(found, bytes);
		},
		put(key, value, options = {}) {
			return locked(key, async () => {
				const bytes = await blobBytes(value);
				const current = await head(key);
				if (options.onlyIf?.etagMatches !== undefined && current?.etag !== options.onlyIf.etagMatches) return null;
				if (options.onlyIf?.etagDoesNotMatch === '*' && current) return null;
				// Unique per write, so rewriting the same bytes still moves the etag forward.
				const etag = createHash('sha256').update(bytes).update(randomUUID()).digest('hex').slice(0, 32);
				await mkdir(dirname(file(key)), { recursive: true });
				const temporary = `${file(key)}.${randomUUID()}.tmp~`;
				await writeFile(temporary, bytes);
				await rename(temporary, file(key));
				const meta: Meta = { etag, ...(options.contentType ? { contentType: options.contentType } : {}), ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}) };
				await writeFile(metaFile(key), JSON.stringify(meta));
				return { etag };
			});
		},
		delete(key) {
			return locked(key, async () => {
				await rm(file(key), { force: true });
				await rm(metaFile(key), { force: true });
			});
		},
		async list(options = {}) {
			const limit = Math.max(1, Math.min(options.limit ?? 1000, 1000));
			const found: string[] = [];
			await walk(root, '', found);
			const keys = found.map(key => key.split(sep).join('/')).filter(key => key.startsWith(options.prefix ?? '')).sort().filter(key => !options.cursor || key > options.cursor);
			const objects: { key: string; size: number; etag: string }[] = [];
			let last: string | undefined;
			let index = 0;
			for (; index < keys.length && objects.length < limit; index++) {
				const item = await head(keys[index]);
				last = keys[index];
				if (item) objects.push({ key: item.key, size: item.size, etag: item.etag });
			}
			const truncated = index < keys.length;
			return { objects, truncated, ...(truncated ? { cursor: last } : {}) };
		}
	};
}

/** Each named blob store is a folder under `dataDir`. */
export function nodePlatform(options: { dataDir: string; mode?: PlatformMode; images?: ImageResizer }): Platform {
	const stores = new Map<string, BlobStore>();
	return {
		name: 'node', mode: options.mode ?? 'production', images: options.images,
		blob(name) {
			if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error('Invalid blob store name');
			let store = stores.get(name);
			if (!store) { store = fileBlobStore(join(options.dataDir, name)); stores.set(name, store); }
			return store;
		}
	};
}
