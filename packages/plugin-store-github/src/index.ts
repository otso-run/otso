/**
 * Keeps posts as files in a GitHub repository. Every write is one commit, refused when the
 * branch or the file moved since it was read, so two editors cannot overwrite each other.
 */
import { CONTENT_PATH_RULE, CONTENT_STORE, DRAFTS_STORE, definePlugin, scopedFetcher, type ContentStoreFactory, type PluginManifest, type Slot } from '@otso/core';
import { createGitHubStore } from './store';

export { createGitHubStore, GitHubStoreError, type GitHubStoreConfig } from './store';

export interface GitHubStoreSettings { owner: string; repo: string; branch: string; token: string; userAgent?: string }

function plugin(id: string, name: string, slot: Slot<ContentStoreFactory>, description: string) {
	const manifest: PluginManifest = {
		id, kind: 'store', version: '0.1.0', name, description,
		capabilities: ['net:api.github.com', 'posts:read', 'posts:write', 'secrets:read'],
		settings: {
			owner: { type: 'string', title: 'Repository owner', description: 'The user or organization the repository belongs to.' },
			repo: { type: 'string', title: 'Repository name' },
			branch: { type: 'string', title: 'Branch', default: 'main' },
			token: { type: 'secret', title: 'GitHub token', description: 'A fine-grained token with read and write access to the repository contents.' },
			userAgent: { type: 'string', title: 'User agent', optional: true, description: 'Sent with every request. Defaults to otso-store-github.' }
		},
		provides: { slots: [slot.name] }
	};
	return definePlugin<GitHubStoreSettings>({
		manifest,
		setup(kit) {
			// Fails at start-up, not on the first post, when the repository is misnamed.
			createGitHubStore(kit.settings);
			kit.provide(slot, scope => createGitHubStore({ ...kit.settings, allowPath: kit.use(CONTENT_PATH_RULE) }, scopedFetcher(scope?.fetcher ?? ((url, init) => kit.fetch(url, init)), scope?.signal)));
		}
	});
}

/** Published posts. */
export const githubStore = plugin('store-github', 'GitHub content store', CONTENT_STORE, 'Keeps published posts as files in a GitHub repository.');
/** Drafts, in a second and private repository, so unpublished writing is never in the public one. */
export const githubDraftsStore = plugin('store-github-drafts', 'GitHub drafts store', DRAFTS_STORE, 'Keeps drafts as files in a second, private GitHub repository.');
export default githubStore;
