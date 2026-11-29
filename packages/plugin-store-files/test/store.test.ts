import * as runner from 'bun:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contentStoreContract, manifestContract } from '@otso/testkit';
import { createFileStore, filesStore } from '../src/index';

const { test, expect } = runner;
const folder = () => mkdtemp(join(tmpdir(), 'otso-files-'));

contentStoreContract(runner, 'files', async () => createFileStore({ dir: await folder() }));
manifestContract(runner, filesStore);

test('files are plain Markdown on disk, with Git blob hashes as revisions', async () => {
	const dir = await folder();
	const store = createFileStore({ dir });
	const saved = await store.write('notes/2026-01-02-a.md', 'hello\n', { expectedHead: await store.head(), message: 'Create' });
	expect(await readFile(join(dir, 'notes/2026-01-02-a.md'), 'utf8')).toBe('hello\n');
	// `git hash-object` of a file holding "hello\n".
	expect(saved.sha).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
	expect([...(await store.paths())!]).toEqual(['notes/2026-01-02-a.md']);
});

test('two stores on one folder still refuse a stale write, and a create never overwrites', async () => {
	const dir = await folder();
	const one = createFileStore({ dir }), two = createFileStore({ dir });
	const head = await one.head();
	const results = await Promise.allSettled([one.write('notes/a.md', '1', { expectedHead: head, message: 'a' }), two.write('notes/b.md', '2', { expectedHead: head, message: 'b' })]);
	expect(results.filter(result => result.status === 'fulfilled').length).toBe(1);
	await expect(one.write(results[0].status === 'fulfilled' ? 'notes/a.md' : 'notes/b.md', 'again', { message: 'create' })).rejects.toMatchObject({ outcome: 'conflict' });
});

test('refuses hidden files and paths the preset does not allow', async () => {
	const store = createFileStore({ dir: await folder(), allowPath: path => path.startsWith('notes/') });
	for (const path of ['.otso-head', '.git/config', 'pages/a.md', 'notes/../a.md']) await expect(store.read(path)).rejects.toThrow('Invalid content path');
});
