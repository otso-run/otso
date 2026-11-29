/**
 * Contract tests for Otso plugins. Each function registers a group of tests with the
 * runner it is given (`describe`, `test` and `expect` from bun:test or vitest), so a plugin
 * outside this repository can prove it behaves like a built-in one:
 *
 *   import * as runner from 'bun:test';
 *   import { blobStoreContract } from '@otso/testkit';
 *   blobStoreContract(runner, 'my store', () => myBlobStore());
 */
import { ContentStoreError, manifestErrors, type BlobStore, type ContentStore, type Plugin } from '@otso/core';

export interface Runner {
	describe(name: string, run: () => void): void;
	test(name: string, run: () => unknown | Promise<unknown>): void;
	expect(value: unknown): any;
}

/** Conditional writes, listing and ranges: what the outbox and receipts rely on. */
export function blobStoreContract({ describe, test, expect }: Runner, name: string, make: () => BlobStore | Promise<BlobStore>): void {
	describe(`${name}: blob store contract`, () => {
		test('reads back what it stored, with its type', async () => {
			const store = await make();
			expect(await store.get('a/one.json')).toBeNull();
			expect(await store.head('a/one.json')).toBeNull();
			const written = await store.put('a/one.json', JSON.stringify({ n: 1 }), { contentType: 'application/json' });
			expect(typeof written?.etag).toBe('string');
			const object = await store.get('a/one.json');
			expect(await object!.json()).toEqual({ n: 1 });
			expect(object!.etag).toBe(written!.etag);
			expect(object!.contentType).toBe('application/json');
			expect((await store.head('a/one.json'))!.size).toBe(7);
		});
		test('create-only writes refuse an existing key', async () => {
			const store = await make();
			expect(await store.put('k', 'first', { onlyIf: { etagDoesNotMatch: '*' } })).not.toBeNull();
			expect(await store.put('k', 'second', { onlyIf: { etagDoesNotMatch: '*' } })).toBeNull();
			expect(await (await store.get('k'))!.text()).toBe('first');
		});
		test('a write with a stale etag is refused, and the etag moves on every write', async () => {
			const store = await make();
			const first = await store.put('k', 'one');
			const second = await store.put('k', 'two', { onlyIf: { etagMatches: first!.etag } });
			expect(second).not.toBeNull();
			expect(second!.etag).not.toBe(first!.etag);
			expect(await store.put('k', 'three', { onlyIf: { etagMatches: first!.etag } })).toBeNull();
			expect(await store.put('missing', 'x', { onlyIf: { etagMatches: first!.etag } })).toBeNull();
			expect(await (await store.get('k'))!.text()).toBe('two');
		});
		test('of two concurrent create-only writes, exactly one wins', async () => {
			const store = await make();
			const results = await Promise.all([1, 2, 3, 4].map(n => store.put('race', String(n), { onlyIf: { etagDoesNotMatch: '*' } })));
			expect(results.filter(Boolean).length).toBe(1);
		});
		test('lists keys in order by prefix, in pages', async () => {
			const store = await make();
			for (const key of ['p/c', 'p/a', 'q/z', 'p/b']) await store.put(key, key);
			const first = await store.list({ prefix: 'p/', limit: 2 });
			expect(first.objects.map((object: { key: string }) => object.key)).toEqual(['p/a', 'p/b']);
			expect(first.truncated).toBe(true);
			const rest = await store.list({ prefix: 'p/', limit: 2, cursor: first.cursor });
			expect(rest.objects.map((object: { key: string }) => object.key)).toEqual(['p/c']);
			expect(rest.truncated).toBe(false);
		});
		test('deletes, and deleting a missing key is not an error', async () => {
			const store = await make();
			await store.put('k', 'x');
			await store.delete('k');
			await store.delete('k');
			expect(await store.get('k')).toBeNull();
			expect((await store.list({ prefix: 'k' })).objects).toEqual([]);
		});
		test('stores bytes and reads a range', async () => {
			const store = await make();
			await store.put('bytes', new Uint8Array([0, 1, 2, 3, 255]));
			expect([...new Uint8Array(await (await store.get('bytes'))!.arrayBuffer())]).toEqual([0, 1, 2, 3, 255]);
			expect([...new Uint8Array(await (await store.get('bytes', { range: { offset: 1, length: 2 } }))!.arrayBuffer())]).toEqual([1, 2]);
		});
	});
}

/** Revisions and stale-write refusal: what Micropub relies on to never lose an edit. */
export function contentStoreContract({ describe, test, expect }: Runner, name: string, make: () => ContentStore | Promise<ContentStore>, paths = { a: 'notes/2026-01-02-a.md', b: 'notes/2026-01-02-b.md' }): void {
	const outcome = async (run: () => Promise<unknown>) => { try { await run(); return 'ok'; } catch (error) { return error instanceof ContentStoreError ? error.outcome : `threw ${String(error)}`; } };
	describe(`${name}: content store contract`, () => {
		test('writes, reads and lists a file', async () => {
			const store = await make();
			expect(await store.read(paths.a)).toBeNull();
			const saved = await store.write(paths.a, 'one', { expectedHead: await store.head(), message: 'Create a' });
			const file = await store.read(paths.a);
			expect(file).toEqual({ path: paths.a, sha: saved.sha, content: 'one' });
			expect((await store.paths())!.has(paths.a)).toBe(true);
			expect(await store.readMany([paths.a, paths.b])).toEqual([file]);
		});
		test('the head moves with every write, and a write against an old head is a conflict', async () => {
			const store = await make();
			const before = await store.head();
			await store.write(paths.a, 'one', { expectedHead: before, message: 'Create a' });
			expect(await store.head()).not.toBe(before);
			expect(await outcome(() => store.write(paths.b, 'two', { expectedHead: before, message: 'Create b' }))).toBe('conflict');
			expect(await store.read(paths.b)).toBeNull();
		});
		test('a write against an old file revision is a conflict', async () => {
			const store = await make();
			const first = await store.write(paths.a, 'one', { expectedHead: await store.head(), message: 'Create a' });
			await store.write(paths.a, 'two', { sha: first.sha, message: 'Edit a' });
			expect(await outcome(() => store.write(paths.a, 'three', { sha: first.sha, message: 'Edit a again' }))).toBe('conflict');
			expect((await store.read(paths.a))!.content).toBe('two');
		});
		test('moves a file in one change', async () => {
			const store = await make();
			await store.write(paths.a, 'one', { expectedHead: await store.head(), message: 'Create a' });
			await store.write(paths.b, 'moved', { expectedHead: await store.head(), message: 'Move a to b', from: paths.a });
			expect(await store.read(paths.a)).toBeNull();
			expect((await store.read(paths.b))!.content).toBe('moved');
		});
		test('writes several files together or not at all', async () => {
			const store = await make();
			const head = await store.head();
			await store.writeMany([{ path: paths.a, content: 'a' }, { path: paths.b, content: 'b' }], { expectedHead: head, message: 'Create both' });
			expect((await store.readMany([paths.a, paths.b])).map((file: { content: string }) => file.content).sort()).toEqual(['a', 'b']);
			expect(await outcome(() => store.writeMany([{ path: paths.a, content: 'x' }], { expectedHead: head, message: 'Stale' }))).toBe('conflict');
			expect((await store.read(paths.a))!.content).toBe('a');
		});
		test('removes a file at its revision, and refuses unsafe paths', async () => {
			const store = await make();
			const saved = await store.write(paths.a, 'one', { expectedHead: await store.head(), message: 'Create a' });
			await store.remove(paths.a, { sha: saved.sha, message: 'Remove a' });
			expect(await store.read(paths.a)).toBeNull();
			let refused = false;
			try { await store.read('../outside.md'); } catch { refused = true; }
			expect(refused).toBe(true);
		});
	});
}

/** A plugin's manifest is valid, and its `provides` and capabilities are what its docs can quote. */
export function manifestContract({ describe, test, expect }: Runner, plugin: Plugin<any>): void {
	describe(`${plugin.manifest.id}: manifest contract`, () => {
		test('the manifest is valid', () => { expect(manifestErrors(plugin.manifest)).toEqual([]); });
		test('the manifest survives JSON, so hosts in other languages can read it', () => { expect(JSON.parse(JSON.stringify(plugin.manifest))).toEqual(plugin.manifest); });
	});
}

/** An access-token check that accepts `client` with the given scopes, for tests. */
export function fakeAuth(me: string, scope = 'create update delete undelete media draft') {
	return {
		async authorize(request: Request, needed: string, options: { bodyToken?: string } = {}) {
			const { ProtocolError } = await import('@otso/core');
			const header = request.headers.get('Authorization');
			const token = header?.match(/^Bearer (.+)$/)?.[1] ?? options.bodyToken;
			if (token !== 'client') throw new ProtocolError(401, 'invalid_token', 'Invalid access token');
			if (needed && !scope.split(' ').includes(needed)) throw new ProtocolError(403, 'insufficient_scope', `Requires ${needed} scope`);
			return { me, clientId: 'https://client.example/' };
		}
	};
}
