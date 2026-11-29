/**
 * The social importer as a plugin: on a schedule, your own Mastodon and Bluesky posts,
 * likes and reposts become posts in your content store.
 */
import { CONTENT_STORE, MASTODON_ACCESS, MEDIA_STORE, definePlugin, safePublicFetch, type PublicFetcher } from '@otso/core';
import { processImport, type ImportConfig } from './importer';

export * from './importer';
export * from './providers';
export * from './duplicates';
export * from './media';
export { htmlToMarkdown } from './html-to-markdown';
export { sameRendering } from './same-rendering';

export interface ImportSocialSettings {
	mastodonInstance?: string;
	mastodonToken?: string;
	blueskyHandle?: string;
	blueskyService: string;
	likes: boolean;
	reposts: boolean;
	markdownLineBreaks: boolean;
	everyMinutes: number;
}

export const importSocial = definePlugin<ImportSocialSettings>({
	manifest: {
		id: 'import-social', kind: 'importer', version: '0.1.0', name: 'Social importer',
		description: 'Brings what you post, like and repost on Mastodon and Bluesky back to your site.',
		// The Mastodon server comes from settings, and liked posts live on any server.
		capabilities: ['blob:state', 'net:*', 'posts:read', 'posts:write', 'media:write', 'secrets:read', 'cron', 'events:emit'],
		settings: {
			mastodonInstance: { type: 'url', title: 'Your Mastodon server', optional: true, description: 'Such as https://mastodon.example. Needs the token below, or the Mastodon plugin connected to the same server.' },
			mastodonToken: { type: 'secret', title: 'Mastodon access token', optional: true, description: 'With the read:statuses, read:favourites and read:accounts scopes. Leave empty when the Mastodon plugin is connected by signing in.' },
			blueskyHandle: { type: 'string', title: 'Your Bluesky handle', optional: true, description: 'Such as you.example.com. Public records are read; no password is needed.' },
			blueskyService: { type: 'url', title: 'Your Bluesky server', default: 'https://bsky.social' },
			likes: { type: 'boolean', title: 'Import likes', default: true },
			reposts: { type: 'boolean', title: 'Import reposts', default: true },
			markdownLineBreaks: { type: 'boolean', title: 'Markdown line breaks', default: false, description: 'Turn on if your site shows a single line break in Markdown as a line break. When off, imported posts with line breaks are kept as HTML.' },
			everyMinutes: { type: 'number', title: 'Minutes between imports', default: 30 }
		},
		provides: { tasks: ['import'], importFrom: ['mastodon', 'bluesky'] }
	},
	setup(kit) {
		const { mastodonInstance, mastodonToken, blueskyHandle, blueskyService, likes, reposts, markdownLineBreaks, everyMinutes } = kit.settings;
		if (mastodonToken && !mastodonInstance) throw new Error('import-social needs mastodonInstance with mastodonToken');
		if (!mastodonInstance && !blueskyHandle) throw new Error('import-social needs a Mastodon server or a Bluesky handle');
		const state = kit.blob('state');
		// Every request is checked against private address ranges, and goes through the kit.
		const fetcher: PublicFetcher = (url, init) => safePublicFetch(url, init, ((input: RequestInfo | URL, options?: RequestInit) => kit.fetch(String(input), options)) as typeof fetch, 10 * 1024 * 1024);
		// It writes to the site, so it does not run from a preview or a development copy.
		kit.task('import', { everyMinutes, outbound: true }, async () => {
			const store = kit.use(CONTENT_STORE);
			if (!store) return { skipped: 'no content store' };
			// Without a token of its own, it borrows the Mastodon plugin's, when that is for the same server.
			const shared = kit.use(MASTODON_ACCESS);
			const token = mastodonToken ?? (mastodonInstance && shared && new URL(shared.instance).origin === new URL(mastodonInstance).origin ? await shared.token() : undefined);
			if (mastodonInstance && !token) void kit.emit('import.warning', { event: 'mastodon_not_connected_failed' });
			const config: ImportConfig = {
				me: kit.me, timeZone: kit.timeZone, state, store: store(), media: kit.use(MEDIA_STORE), likes, reposts, markdownLineBreaks,
				...(mastodonInstance && token ? { mastodon: { instance: mastodonInstance, token } } : {}),
				...(blueskyHandle ? { bluesky: { identifier: blueskyHandle.replace(/^@/, ''), service: blueskyService } } : {}),
				log: entry => { if (String(entry.event).endsWith('failed')) void kit.emit('import.warning', entry); }
			};
			return processImport(config, { fetcher });
		});
	}
});
export default importSocial;
