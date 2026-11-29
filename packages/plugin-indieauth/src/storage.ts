/**
 * The server's whole state is one small document: the owner's passkeys, sessions, pending
 * requests and token hashes. Kept in a blob store, each operation is a read, a change and a
 * conditional write, tried again if another request wrote first. That needs nothing from the
 * host beyond the blob store every platform has.
 */
import type { BlobStore } from '@otso/core';
import type { StateStorage } from './state';

/** Passkey public keys are bytes, which JSON has no form for. */
const BYTES = '$bytes';
function encode(value: unknown): string {
	return JSON.stringify(value, (_key, item) => item instanceof Uint8Array ? { [BYTES]: btoa(String.fromCharCode(...item)) } : item);
}
function decode<T>(text: string): T {
	return JSON.parse(text, (_key, item) => item && typeof item === 'object' && typeof item[BYTES] === 'string' && Object.keys(item).length === 1 ? Uint8Array.from(atob(item[BYTES]), char => char.charCodeAt(0)) : item) as T;
}

export function blobStateStorage(blobs: BlobStore, prefix = 'indieauth/'): StateStorage {
	const storage: StateStorage = {
		async get<T>(key: string) { const object = await blobs.get(prefix + key + '.json'); return object ? decode<T>(await object.text()) : undefined; },
		async put(key, value) { await blobs.put(prefix + key + '.json', encode(value), { contentType: 'application/json' }); },
		async transaction<T>(run: (storage: StateStorage) => Promise<T>): Promise<T> {
			for (let attempt = 0; attempt < 8; attempt++) {
				const stored = new Map<string, { etag?: string; value: unknown }>();
				const writes = new Map<string, unknown>();
				const view: StateStorage = {
					async get<V>(key: string) {
						if (writes.has(key)) return structuredClone(writes.get(key)) as V;
						if (!stored.has(key)) {
							const object = await blobs.get(prefix + key + '.json');
							stored.set(key, object ? { etag: object.etag, value: decode(await object.text()) } : { value: undefined });
						}
						return structuredClone(stored.get(key)!.value) as V;
					},
					async put(key, value) { if (!stored.has(key)) await view.get(key); writes.set(key, structuredClone(value)); },
					transaction: inner => inner(view)
				};
				const result = await run(view);
				let raced = false;
				for (const [key, value] of writes) {
					const etag = stored.get(key)?.etag;
					// Most operations only read, and a read costs no write.
					if (etag && encode(value) === encode(stored.get(key)!.value)) continue;
					const written = await blobs.put(prefix + key + '.json', encode(value), { contentType: 'application/json', onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' } });
					if (!written) { raced = true; break; }
				}
				if (!raced) return result;
			}
			throw new Error('indieauth:temporarily_unavailable');
		}
	};
	return storage;
}
