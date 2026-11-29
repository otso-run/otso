/**
 * Where posts live as files: a Git repository, a folder, a bucket.
 * A store only reads and writes text files with revisions; a preset decides what is in them.
 */
export type StoreOutcome = 'rejected' | 'conflict' | 'unavailable' | 'unknown';

/**
 * `conflict`: the file or branch changed since it was read. `unknown`: the write may or
 * may not have landed, so the caller must check before retrying.
 */
export class ContentStoreError extends Error {
	constructor(public readonly outcome: StoreOutcome, public readonly status?: number) {
		super(`Content store ${outcome}${status ? ` (${status})` : ''}`);
		this.name = 'ContentStoreError';
	}
}

export interface StoredFile { path: string; sha: string; content: string }

export interface ContentStore {
	/** The revision of the whole store. A write given `expectedHead` is refused if it moved. */
	head(): Promise<string>;
	/** Every file path, or undefined when the listing is unavailable. */
	paths(): Promise<Set<string> | undefined>;
	read(path: string): Promise<StoredFile | null>;
	/** Missing files are left out. */
	readMany(paths: string[]): Promise<StoredFile[]>;
	/** With `from`, the file moves: the new path is written and the old one removed together. */
	write(path: string, content: string, options: { sha?: string; expectedHead?: string; message: string; from?: string }): Promise<{ sha: string; commit: string }>;
	/** Several files in one change, all or nothing. */
	writeMany(files: { path: string; content: string }[], options: { expectedHead: string; message: string; body?: string }): Promise<{ commit: string }>;
	remove(path: string, options: { sha: string; message: string }): Promise<void>;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
/** What one request brings to a store or an auth check: its deadline, and a replacement `fetch` in tests. */
export interface RequestScope { signal?: AbortSignal; fetcher?: Fetcher }
/** Makes a store for one request, so the request's deadline bounds the store's own calls. */
export type ContentStoreFactory = (scope?: RequestScope) => ContentStore;

/** `fetcher` with `signal` added to every call. */
export function scopedFetcher(fetcher: Fetcher, signal?: AbortSignal): Fetcher {
	if (!signal) return fetcher;
	return (url, init) => fetcher(url, { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
}

/** Refuses paths that could leave the store's root or confuse a URL. */
export function safeContentPath(path: string): boolean {
	return !!path && path.length <= 512 && !path.startsWith('/') && !/[\\%?#\u0000-\u001f\u007f]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..');
}
