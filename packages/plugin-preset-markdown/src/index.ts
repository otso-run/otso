/**
 * Posts as Markdown files with YAML front matter. This package is both a library
 * (reading and writing post files) and the plugin that tells the content store which
 * paths are post files.
 */
import { CONTENT_PATH_RULE, definePlugin } from '@otso/core';
import { validContentPath } from './paths';

export * from './document';
export * from './paths';
export * from './parse-post';
export * from './post-types';
export { sanitizePublishingHtml } from './sanitize';

export const markdownPreset = definePlugin({
	manifest: {
		id: 'preset-markdown', kind: 'preset', version: '0.1.0', name: 'Markdown posts',
		description: 'Keeps each post as a Markdown file with YAML front matter, in a folder per post type.',
		capabilities: [],
		provides: { slots: ['content-path-rule'], layout: { file: '<type-plural>/<YYYY-MM-DD>-<slug>.md', address: '/<YYYY>/<MM>/<DD>/<slug>/' } }
	},
	setup(kit) { kit.provide(CONTENT_PATH_RULE, validContentPath); }
});
export default markdownPreset;
