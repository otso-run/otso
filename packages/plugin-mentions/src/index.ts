/**
 * Mentions as a plugin: a copy of the site's Webmentions (received by webmention.io), and the
 * replies, likes and reposts on the owner's own Mastodon and Bluesky copies of each post, read
 * straight from those networks. Pages ask one endpoint for a post's mentions or for counts.
 */
import { AUTH, ProtocolError, definePlugin } from '@otso/core';
import { postPaths, publicMention, readCounts, readMentions, readModeration, syncWebmentions, writeModeration } from './archive';
import { syncBackfeed } from './backfeed';
import { mastodonAccount, type MentionsConfig } from './config';
import { applyModeration, isHidden, parseModerationAction } from './model';

export * from './model';
export * from './archive';
export * from './backfeed';
export * from './config';
export { blueskyHtml } from './bluesky-richtext';

export interface MentionsSettings {
	path: string;
	webmentionIoToken?: string;
	mastodonProfile?: string;
	blueskyHandle?: string;
	targetsPath: string;
}

const PRIVATE = { 'cache-control': 'no-store' };
const PUBLIC = { 'cache-control': 'public, max-age=60' };

export const mentions = definePlugin<MentionsSettings>({
	manifest: {
		id: 'mentions', kind: 'endpoint', version: '0.1.0', name: 'Mentions',
		description: 'Keeps a copy of your Webmentions and of the replies, likes and reposts on your Mastodon and Bluesky posts, and serves them to your pages.',
		// The Mastodon instance comes from settings.
		capabilities: ['blob:state', 'net:*', 'cron', 'secrets:read'],
		settings: {
			path: { type: 'string', title: 'Endpoint path', default: '/api/webmentions' },
			webmentionIoToken: { type: 'secret', title: 'webmention.io token', optional: true, description: 'From webmention.io settings. Without it, Webmentions are read live and not kept.' },
			mastodonProfile: { type: 'url', title: 'Your Mastodon profile', optional: true, description: 'Such as https://mastodon.example/@you. Replies to your posts there are read back.' },
			blueskyHandle: { type: 'string', title: 'Your Bluesky handle', optional: true, description: 'Such as you.example.com.' },
			targetsPath: { type: 'string', title: 'List of posts with social copies', default: '/backfeed.json', description: 'A JSON file your site builds: { "posts": [{ "path", "published", "syndication": [...] }] }.' }
		},
		provides: { routes: ['/api/webmentions'], tasks: ['webmentions', 'backfeed'] }
	},
	setup(kit) {
		const { path, webmentionIoToken, mastodonProfile, blueskyHandle, targetsPath } = kit.settings;
		for (const [name, value] of [['path', path], ['targetsPath', targetsPath]]) if (!value.startsWith('/')) throw new Error(`mentions ${name} must start with /`);
		const host = new URL(kit.origin).hostname;
		const config: MentionsConfig = {
			state: kit.blob('state'), origin: kit.origin, host, webmentionIoToken, targetsPath,
			accounts: { mastodon: mastodonAccount(mastodonProfile), ...(blueskyHandle ? { bluesky: blueskyHandle.replace(/^@/, '') } : {}) }
		};
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => kit.fetch(String(input), init)) as typeof fetch;
		/** The owner, by an access token with the `update` scope. */
		const owner = async (request: Request) => {
			const auth = kit.use(AUTH);
			if (!auth || !request.headers.has('Authorization')) return false;
			await auth.authorize(request, 'update');
			return true;
		};
		const refused = (cause: unknown) => {
			if (cause instanceof ProtocolError) return Response.json({ error: cause.message }, { status: cause.status, headers: PRIVATE });
			throw cause;
		};

		/**
		 * `?target=/2025/09/29/slug/` (repeatable, for a post's old addresses) returns that post's
		 * mentions; `?counts` returns how many each post has. Visitors never receive hidden
		 * mentions. The owner, sending an access token, also gets the hidden ones, marked.
		 */
		kit.route('GET', path, async (request, { url }) => {
			if (url.searchParams.has('counts')) return Response.json({ counts: (await readCounts(config.state)) ?? null }, { headers: PUBLIC });
			const paths = postPaths(url.searchParams.getAll('target'), host);
			if (!paths.length) return Response.json({ error: 'Name a post with ?target=.' }, { status: 400, headers: PRIVATE });
			let isOwner = false;
			try { isOwner = await owner(request); } catch (cause) { return refused(cause); }
			const [{ mentions: all, archived }, moderation] = await Promise.all([readMentions(config, paths, fetcher), readModeration(config.state)]);
			const shown = all.map(mention => ({ ...publicMention(mention), hidden: isHidden(mention, moderation) })).filter(mention => isOwner || !mention.hidden);
			return Response.json({ mentions: shown, archived, owner: isOwner, ...(isOwner ? { moderation } : {}) }, { headers: isOwner ? PRIVATE : PUBLIC });
		});
		/** The owner hides or shows one mention, or everything from one person. */
		kit.route('POST', path, async request => {
			try { if (!(await owner(request))) return Response.json({ error: 'Send an access token.' }, { status: 401, headers: PRIVATE }); } catch (cause) { return refused(cause); }
			const change = parseModerationAction(await request.json().catch(() => null));
			if (!change) return Response.json({ error: 'That change is not valid.' }, { status: 400, headers: PRIVATE });
			const moderation = applyModeration(await readModeration(config.state), change);
			await writeModeration(config.state, moderation);
			return Response.json({ moderation }, { headers: PRIVATE });
		});

		kit.task('webmentions', { everyMinutes: 10 }, () => syncWebmentions(config, fetcher));
		kit.task('backfeed', { everyMinutes: 5 }, () => syncBackfeed(config, fetcher));
	}
});
export default mentions;
