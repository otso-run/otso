/**
 * Commits a draft's Markdown to GitHub when the person pauses, so the repository keeps a
 * readable version history beside Automerge's own. A renamed draft moves its file in the same
 * commit; a deleted draft's file is removed.
 */
import type { ContentStore } from '@otso/core';

/** What was last committed for one draft. */
export interface Committed { path: string; sha: string; markdown: string }

export interface SnapshotInput { path: string; markdown: string; title: string; deleted: boolean }

/** A file changed by someone else (409), or written without its current revision (422). */
const stale = (error: unknown) => {
	const { status, outcome } = (error ?? {}) as { status?: number; outcome?: string };
	return outcome === 'conflict' || status === 409 || status === 422;
};

export async function commitSnapshot(store: ContentStore, input: SnapshotInput, last: Committed | undefined): Promise<Committed | undefined> {
	const name = input.title.trim() || 'untitled draft';
	if (input.deleted) {
		if (!last) return undefined;
		const current = await store.read(last.path);
		if (current) await store.remove(last.path, { sha: current.sha, message: `Remove draft: ${name}` });
		return undefined;
	}
	if (last && last.path === input.path && last.markdown === input.markdown) return last;
	const message = `${last ? 'Update' : 'Save'} draft: ${name}`;

	if (last && last.path !== input.path) {
		// Renamed: add the new file and delete the old one in one commit, if the old one is still there.
		if (await store.read(last.path)) {
			for (let attempt = 0; ; attempt++) {
				try {
					const { sha } = await store.write(input.path, input.markdown, { message, from: last.path, expectedHead: await store.head() });
					return { path: input.path, sha, markdown: input.markdown };
				} catch (error) {
					// The branch moved between reading its head and committing: once more.
					if (!stale(error) || attempt > 0) throw error;
				}
			}
		}
	}

	const sha = last && last.path === input.path ? last.sha : (await store.read(input.path))?.sha;
	try {
		const result = await store.write(input.path, input.markdown, { message, ...(sha ? { sha } : {}) });
		return { path: input.path, sha: result.sha, markdown: input.markdown };
	} catch (error) {
		// Someone else wrote the file, such as an app still on direct GitHub sync. The live
		// document already merged every device's edits, so it is written over that file.
		if (!stale(error)) throw error;
		const current = await store.read(input.path);
		const result = await store.write(input.path, input.markdown, { message, ...(current ? { sha: current.sha } : {}) });
		return { path: input.path, sha: result.sha, markdown: input.markdown };
	}
}
