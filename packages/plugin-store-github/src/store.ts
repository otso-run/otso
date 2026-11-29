import { ContentStoreError, safeContentPath, type ContentStore, type Fetcher, type StoreOutcome } from '@otso/core';

export interface GitHubStoreConfig {
	owner: string; repo: string; branch: string; token: string;
	/** Sent as the User-Agent, which GitHub requires. */
	userAgent?: string;
	/** Which paths the store may touch. Any safe relative path by default. */
	allowPath?: (path: string) => boolean;
}

export class GitHubStoreError extends ContentStoreError {
	constructor(outcome: StoreOutcome, status?: number) {
		super(outcome, status);
		this.message = `GitHub content ${outcome}${status ? ` (${status})` : ''}`;
		this.name = 'GitHubStoreError';
	}
}

const maxBytes = 1024 * 1024;

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid response object');
	return value as Record<string, unknown>;
}

function encode(content: string): string {
	const bytes = new TextEncoder().encode(content);
	if (bytes.length > maxBytes) throw new Error('Content exceeds 1 MiB');
	return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}

function decode(content: string): string {
	const raw = atob(content.replace(/\s/g, ''));
	if (raw.length > maxBytes) throw new Error('Content exceeds 1 MiB');
	return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, char => char.charCodeAt(0)));
}

/** No retries: a failed response after PUT can leave the outcome ambiguous. */
export function createGitHubStore(config: GitHubStoreConfig, fetcher: Fetcher = fetch): ContentStore {
	const validatePath = (path: string): void => {
		if (!safeContentPath(path) || (config.allowPath && !config.allowPath(path))) throw new Error('Invalid content path');
	};
	for (const value of [config.owner, config.repo]) {
		if (!/^[\w.-]+$/.test(value) || value === '.' || value === '..') throw new Error('Invalid GitHub repository');
	}
	if (!config.branch.trim() || !config.token.trim()) throw new Error('GitHub branch and credential are required');
	const endpoint = `https://api.github.com/repos/${config.owner}/${config.repo}/contents/`;
	const headers = {
		Authorization: `Bearer ${config.token}`,
		Accept: 'application/vnd.github+json',
		'Content-Type': 'application/json',
		'X-GitHub-Api-Version': '2022-11-28',
		'User-Agent': config.userAgent?.trim() || 'otso-store-github'
	};
	const fileUrl = (path: string) => endpoint + path.split('/').map(encodeURIComponent).join('/');

	async function request(url: string, init: RequestInit, writing = false) {
		try {
			return await fetcher(url, { ...init, headers, cache: 'no-store', signal: AbortSignal.timeout(8000) });
		} catch {
			throw new GitHubStoreError(writing ? 'unknown' : 'unavailable');
		}
	}

	return {
		async head(): Promise<string> {
			const response = await request(`https://api.github.com/repos/${config.owner}/${config.repo}/git/ref/heads/${config.branch.split('/').map(encodeURIComponent).join('/')}`, { method: 'GET' });
			if (!response.ok) throw new GitHubStoreError('unavailable', response.status);
			try {
				const ref = object(await response.json());
				const target = object(ref.object);
				if (typeof target.sha !== 'string' || !target.sha) throw new Error();
				return target.sha;
			} catch { throw new GitHubStoreError('unavailable'); }
		},
		/**
		 * Every file path on the branch, from one Git tree request, so lookups need not probe
		 * each folder and date. Undefined when the tree is unavailable or truncated.
		 */
		async paths(): Promise<Set<string> | undefined> {
			const response = await request(`https://api.github.com/repos/${config.owner}/${config.repo}/git/trees/${config.branch.split('/').map(encodeURIComponent).join('/')}?recursive=1`, { method: 'GET' }).catch(() => undefined);
			if (!response?.ok) return;
			try {
				const tree = object(await response.json());
				if (tree.truncated !== false || !Array.isArray(tree.tree)) return;
				return new Set(tree.tree.flatMap(entry => entry && typeof entry === 'object' && (entry as { type?: unknown }).type === 'blob' && typeof (entry as { path?: unknown }).path === 'string' ? [(entry as { path: string }).path] : []));
			} catch { return; }
		},
		async read(path: string): Promise<{ path: string; sha: string; content: string } | null> {
			validatePath(path);
			const response = await request(`${fileUrl(path)}?ref=${encodeURIComponent(config.branch)}`, { method: 'GET' });
			if (response.status === 404) return null;
			if (!response.ok) throw new GitHubStoreError('unavailable', response.status);
			try {
				const file = object(await response.json());
				if (file.type !== 'file' || file.path !== path || typeof file.sha !== 'string' || !file.sha || file.encoding !== 'base64' || typeof file.content !== 'string') {
					throw new Error('Invalid file response');
				}
				return { path, sha: file.sha, content: decode(file.content) };
			} catch { throw new GitHubStoreError('unavailable', response.status); }
		},
		/**
		 * Reads many post files in one GraphQL request (100 per request), so a listing costs a
		 * few subrequests rather than one per post. Missing or binary files are left out.
		 */
		async readMany(paths: string[]): Promise<{ path: string; sha: string; content: string }[]> {
			for (const path of paths) validatePath(path);
			const files: { path: string; sha: string; content: string }[] = [];
			for (let start = 0; start < paths.length; start += 100) {
				const batch = paths.slice(start, start + 100);
				const fields = batch.map((_, index) => `f${index}: object(expression: $e${index}) { ... on Blob { oid text isBinary isTruncated } }`).join(' ');
				const variables: Record<string, string> = { owner: config.owner, name: config.repo };
				batch.forEach((path, index) => { variables[`e${index}`] = `${config.branch}:${path}`; });
				const response = await request('https://api.github.com/graphql', {
					method: 'POST', body: JSON.stringify({
						query: `query Read($owner: String!, $name: String!, ${batch.map((_, index) => `$e${index}: String!`).join(', ')}) { repository(owner: $owner, name: $name) { ${fields} } }`,
						variables
					})
				});
				if (!response.ok) throw new GitHubStoreError('unavailable', response.status);
				try {
					const result = object(await response.json());
					if (Array.isArray(result.errors) && result.errors.length) throw new Error();
					const repository = object(object(result.data).repository);
					batch.forEach((path, index) => {
						const blob = repository[`f${index}`];
						if (!blob || typeof blob !== 'object') return;
						const { oid, text, isBinary, isTruncated } = blob as Record<string, unknown>;
						if (isBinary || isTruncated || typeof oid !== 'string' || typeof text !== 'string') return;
						files.push({ path, sha: oid, content: text });
					});
				} catch { throw new GitHubStoreError('unavailable', response.status); }
			}
			return files;
		},
		/**
		 * Several files changed in one commit, for a batch edit. All or nothing: the commit is refused
		 * if the branch moved since `expectedHead`. `body` is the rest of the commit message.
		 */
		async writeMany(files: { path: string; content: string }[], options: { expectedHead: string; message: string; body?: string }): Promise<{ commit: string }> {
			if (!files.length || files.length > 200) throw new Error('A batch commit holds 1 to 200 files');
			if (new Set(files.map(file => file.path)).size !== files.length) throw new Error('A batch commit names each file once');
			for (const file of files) validatePath(file.path);
			if (!options.message.trim() || !options.expectedHead.trim()) throw new Error('Commit message and expected head must not be empty');
			const response = await request('https://api.github.com/graphql', {
				method: 'POST', body: JSON.stringify({
					query: 'mutation Publish($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
					variables: { input: {
						branch: { repositoryNameWithOwner: `${config.owner}/${config.repo}`, branchName: config.branch },
						expectedHeadOid: options.expectedHead, message: { headline: options.message, ...(options.body?.trim() ? { body: options.body } : {}) },
						fileChanges: { additions: files.map(file => ({ path: file.path, contents: encode(file.content) })) }
					} }
				})
			}, true);
			if (!response.ok) throw new GitHubStoreError(response.status >= 500 ? 'unknown' : 'rejected', response.status);
			let result: Record<string, unknown>;
			try { result = object(await response.json()); } catch { throw new GitHubStoreError('unknown'); }
			if (Array.isArray(result.errors) && result.errors.length) {
				const stale = result.errors.some(error => error?.type === 'STALE_DATA' || /expected.*(branch|head)|branch.*(moved|point)/i.test(String(error?.message)));
				throw new GitHubStoreError(stale ? 'conflict' : 'rejected');
			}
			try {
				const commit = object(object(object(result.data).createCommitOnBranch).commit).oid;
				if (typeof commit !== 'string' || !commit) throw new Error();
				return { commit };
			} catch { throw new GitHubStoreError('unknown'); }
		},
		/** With `from`, the file moves: the new path is added and the old one deleted in one commit. */
		async write(path: string, content: string, options: { sha?: string; expectedHead?: string; message: string; from?: string }): Promise<{ sha: string; commit: string }> {
			validatePath(path);
			const from = options.from !== undefined && options.from !== path ? options.from : undefined;
			if (from !== undefined) {
				validatePath(from);
				if (options.expectedHead === undefined) throw new Error('Moving a file requires the expected head');
			}
			if (!options.message.trim() || (options.sha !== undefined && !options.sha.trim())) throw new Error('Commit message and supplied revision must not be empty');
			if (options.expectedHead !== undefined) {
				if (!options.expectedHead.trim()) throw new Error('Expected head must not be empty');
				const response = await request('https://api.github.com/graphql', {
					method: 'POST', body: JSON.stringify({
						query: 'mutation Publish($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
						variables: { input: {
							branch: { repositoryNameWithOwner: `${config.owner}/${config.repo}`, branchName: config.branch },
							expectedHeadOid: options.expectedHead, message: { headline: options.message },
							fileChanges: { additions: [{ path, contents: encode(content) }], ...(from !== undefined ? { deletions: [{ path: from }] } : {}) }
						} }
					})
				}, true);
				if (!response.ok) throw new GitHubStoreError(response.status >= 500 ? 'unknown' : 'rejected', response.status);
				let result: Record<string, unknown>;
				try { result = object(await response.json()); } catch { throw new GitHubStoreError('unknown'); }
				if (Array.isArray(result.errors) && result.errors.length) {
					const stale = result.errors.some(error => error?.type === 'STALE_DATA' || /expected.*(branch|head)|branch.*(moved|point)/i.test(String(error?.message)));
					throw new GitHubStoreError(stale ? 'conflict' : 'rejected');
				}
				try {
					const commit = object(object(object(result.data).createCommitOnBranch).commit).oid;
					if (typeof commit !== 'string' || !commit) throw new Error();
					const bytes = new TextEncoder().encode(content);
					const prefix = new TextEncoder().encode(`blob ${bytes.length}\0`);
					const blob = new Uint8Array(prefix.length + bytes.length);
					blob.set(prefix); blob.set(bytes, prefix.length);
					const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', blob)), byte => byte.toString(16).padStart(2, '0')).join('');
					return { sha, commit };
				} catch { throw new GitHubStoreError('unknown'); }
			}
			const response = await request(fileUrl(path), {
				method: 'PUT',
				body: JSON.stringify({ message: options.message, branch: config.branch, content: encode(content), ...(options.sha !== undefined ? { sha: options.sha } : {}) })
			}, true);
			if (!response.ok) {
				throw new GitHubStoreError(response.status === 409 ? 'conflict' : response.status >= 500 ? 'unknown' : 'rejected', response.status);
			}
			try {
				const result = object(await response.json());
				const blob = object(result.content);
				const commit = object(result.commit);
				if (typeof blob.sha !== 'string' || !blob.sha || typeof commit.sha !== 'string' || !commit.sha) throw new Error('Invalid commit response');
				return { sha: blob.sha, commit: commit.sha };
			} catch { throw new GitHubStoreError('unknown', response.status); }
		},
		/** Takes a file out of the branch in one commit. Refused as a conflict when the file is no longer at `sha`. */
		async remove(path: string, options: { sha: string; message: string }): Promise<void> {
			validatePath(path);
			if (!options.message.trim() || !options.sha.trim()) throw new Error('Commit message and revision must not be empty');
			const response = await request(fileUrl(path), { method: 'DELETE', body: JSON.stringify({ message: options.message, branch: config.branch, sha: options.sha }) }, true);
			// Already gone is the outcome asked for.
			if (response.ok || response.status === 404) return;
			throw new GitHubStoreError(response.status === 409 || response.status === 422 ? 'conflict' : response.status >= 500 ? 'unknown' : 'rejected', response.status);
		}
	};
}
