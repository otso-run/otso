/**
 * Keeps posts as files in a folder on this machine, for a site whose generator reads a local
 * folder (or a Git checkout that something else commits and pushes).
 *
 * Revisions work as they do in Git: a file's revision is its Git blob hash, and the folder has
 * a head that moves with every write. Writes are serialized inside one process, so point only
 * one Otso process at a folder.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CONTENT_PATH_RULE, CONTENT_STORE, ContentStoreError, definePlugin, safeContentPath, type ContentStore } from '@otso/core';

const HEAD_FILE = '.otso-head';
const maxBytes = 1024 * 1024;
const blobSha = (content: string) => { const bytes = Buffer.from(content, 'utf8'); return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'); };

/** One queue per folder, shared by every store object made for it. */
const queues = new Map<string, Promise<unknown>>();

export function createFileStore(options: { dir: string; allowPath?: (path: string) => boolean }): ContentStore {
	const { dir } = options;
	const check = (path: string) => { if (!safeContentPath(path) || path === HEAD_FILE || path.split('/').some(part => part.startsWith('.')) || (options.allowPath && !options.allowPath(path))) throw new Error('Invalid content path'); };
	const file = (path: string) => join(dir, ...path.split('/'));
	function serial<T>(run: () => Promise<T>): Promise<T> {
		const next = (queues.get(dir) ?? Promise.resolve()).then(run, run);
		queues.set(dir, next.catch(() => undefined));
		return next;
	}
	async function head(): Promise<string> {
		try { return (await readFile(join(dir, HEAD_FILE), 'utf8')).trim() || 'empty'; } catch { return 'empty'; }
	}
	async function read(path: string) {
		check(path);
		let content: string;
		try { content = await readFile(file(path), 'utf8'); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'EISDIR') return null; throw new ContentStoreError('unavailable'); }
		return { path, sha: blobSha(content), content };
	}
	async function put(path: string, content: string): Promise<void> {
		if (Buffer.byteLength(content, 'utf8') > maxBytes) throw new Error('Content exceeds 1 MiB');
		await mkdir(dirname(file(path)), { recursive: true });
		const temporary = `${file(path)}.${randomUUID()}.tmp`;
		await writeFile(temporary, content, 'utf8');
		await rename(temporary, file(path));
	}
	async function advance(): Promise<string> {
		const next = randomUUID().replaceAll('-', '');
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, HEAD_FILE), next, 'utf8');
		return next;
	}
	async function walk(folder: string, prefix: string, found: Set<string>): Promise<void> {
		let entries;
		try { entries = await readdir(folder, { withFileTypes: true }); } catch { return; }
		for (const entry of entries) {
			if (entry.name.startsWith('.') || entry.name.endsWith('.tmp')) continue;
			if (entry.isDirectory()) await walk(join(folder, entry.name), `${prefix}${entry.name}/`, found);
			else if (entry.isFile()) found.add(prefix + entry.name);
		}
	}
	return {
		head,
		async paths() { const found = new Set<string>(); await walk(dir, '', found); return found; },
		read,
		async readMany(paths) {
			const files = await Promise.all(paths.map(read));
			return files.filter(found => found !== null);
		},
		write(path, content, options) {
			check(path);
			const from = options.from !== undefined && options.from !== path ? options.from : undefined;
			if (from !== undefined) { check(from); if (options.expectedHead === undefined) throw new Error('Moving a file requires the expected head'); }
			if (!options.message.trim() || (options.sha !== undefined && !options.sha.trim())) throw new Error('Commit message and supplied revision must not be empty');
			if (Buffer.byteLength(content, 'utf8') > maxBytes) throw new Error('Content exceeds 1 MiB');
			return serial(async () => {
				if (options.expectedHead !== undefined && options.expectedHead !== await head()) throw new ContentStoreError('conflict');
				const current = await read(path);
				if (options.sha !== undefined ? current?.sha !== options.sha : options.expectedHead === undefined && current) throw new ContentStoreError('conflict');
				try {
					await put(path, content);
					if (from !== undefined) await rm(file(from), { force: true });
					return { sha: blobSha(content), commit: await advance() };
				} catch (error) { if (error instanceof ContentStoreError) throw error; throw new ContentStoreError('unknown'); }
			});
		},
		writeMany(files, options) {
			if (!files.length || files.length > 200) throw new Error('A batch commit holds 1 to 200 files');
			if (new Set(files.map(item => item.path)).size !== files.length) throw new Error('A batch commit names each file once');
			for (const item of files) { check(item.path); if (Buffer.byteLength(item.content, 'utf8') > maxBytes) throw new Error('Content exceeds 1 MiB'); }
			if (!options.message.trim() || !options.expectedHead.trim()) throw new Error('Commit message and expected head must not be empty');
			return serial(async () => {
				if (options.expectedHead !== await head()) throw new ContentStoreError('conflict');
				try { for (const item of files) await put(item.path, item.content); return { commit: await advance() }; }
				catch { throw new ContentStoreError('unknown'); }
			});
		},
		remove(path, options) {
			check(path);
			if (!options.message.trim() || !options.sha.trim()) throw new Error('Commit message and revision must not be empty');
			return serial(async () => {
				const current = await read(path);
				if (!current) return;
				if (current.sha !== options.sha) throw new ContentStoreError('conflict');
				await rm(file(path), { force: true });
				await advance();
			});
		}
	};
}

export const filesStore = definePlugin<{ dir: string }>({
	manifest: {
		id: 'store-files', kind: 'store', version: '0.1.0', name: 'Folder content store',
		description: 'Keeps published posts as files in a folder on this machine.',
		capabilities: ['posts:read', 'posts:write'],
		settings: { dir: { type: 'string', title: 'Content folder', description: 'An absolute path. Post folders such as notes/ are created inside it.' } },
		provides: { slots: ['content-store'] }
	},
	setup(kit) {
		if (!kit.settings.dir.startsWith('/')) throw new Error('store-files dir must be an absolute path');
		kit.provide(CONTENT_STORE, () => createFileStore({ dir: kit.settings.dir, allowPath: kit.use(CONTENT_PATH_RULE) }));
	}
});
export default filesStore;
