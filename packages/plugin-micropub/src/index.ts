/**
 * Micropub and its media endpoint as a plugin. It needs an auth plugin (who may post) and a
 * content store plugin (where posts go), and finds both through the kit's slots.
 */
import { AUTH, CONTENT_STORE, DOCUMENT_ENRICHERS, MCP_TOOLS, MEDIA_STORE, PUBLICATION_QUEUE, SYNDICATION_TARGETS, definePlugin, type MediaStore, type SavedPost } from '@otso/core';
import { createMediaHandler, serveMedia } from './media';
import { createMicropubHandler } from './micropub';
import { micropubMcpTools } from './mcp-tools';

export { createMicropubHandler, timestamp, type MicropubOptions } from './micropub';
export { createMediaHandler, serveMedia, storeMedia, mediaKind, MAX_MEDIA_BYTES } from './media';
export * from './micropub-list';
export { MICROPUB_TOOLS, callMicropubTool, fitList, micropubMcpTools, type MicropubCall } from './mcp-tools';

export interface MicropubSettings {
	path: string;
	media: boolean;
	mediaPath: string;
	mediaPrefix: string;
	mediaBaseUrl?: string;
}

export const micropub = definePlugin<MicropubSettings>({
	manifest: {
		id: 'micropub', kind: 'endpoint', version: '0.1.0', name: 'Micropub',
		description: 'Create, edit, delete and list posts from any Micropub client, with a media endpoint for uploads.',
		capabilities: ['blob:media', 'posts:read', 'posts:write', 'media:read', 'media:write', 'events:emit'],
		settings: {
			path: { type: 'string', title: 'Endpoint path', default: '/micropub' },
			media: { type: 'boolean', title: 'Accept uploads', default: true, description: 'Photo, video and audio files, up to 25 MiB each.' },
			mediaPath: { type: 'string', title: 'Path uploads are served under', default: '/media/' },
			mediaPrefix: { type: 'string', title: 'Key prefix inside the media store', default: 'publishing/' },
			mediaBaseUrl: { type: 'url', title: 'Public media origin', optional: true, description: 'An https origin that serves the media store directly. Leave empty to serve uploads from the site.' }
		},
		provides: {
			routes: ['/micropub', '/micropub/media', '/media/*'],
			micropub: ['q=config', 'q=syndicate-to', 'q=source', 'q=channels', 'post-list', 'post-types', 'post-status', 'mp-slug', 'mp-channel', 'mp-photo-alt', 'mp-post-type', 'syndication-thread'],
			slots: ['media-store', 'mcp-tools'],
			events: ['post.saved']
		}
	},
	setup(kit) {
		const { path, mediaPath, mediaPrefix, mediaBaseUrl } = kit.settings;
		for (const [name, value] of [['path', path], ['mediaPath', mediaPath]]) if (!value.startsWith('/')) throw new Error(`micropub ${name} must start with /`);
		if (!mediaPath.endsWith('/')) throw new Error('micropub mediaPath must end with /');
		const media: MediaStore | undefined = kit.settings.media ? { blobs: kit.blob('media'), prefix: mediaPrefix, path: mediaPath, ...(mediaBaseUrl ? { baseUrl: mediaBaseUrl } : {}) } : undefined;
		if (media) kit.provide(MEDIA_STORE, media);
		const mediaEndpoint = `${path.replace(/\/$/, '')}/media`;

		const handle = (request: Request): Response | Promise<Response> => {
			const auth = kit.use(AUTH), store = kit.use(CONTENT_STORE);
			// Without someone to check tokens and somewhere to keep posts, the endpoint answers 503.
			if (!auth || !store) return createMicropubHandler(undefined)(request);
			const queue = kit.use(PUBLICATION_QUEUE);
			return createMicropubHandler({
				me: kit.me, timeZone: kit.timeZone, auth, store, media, mediaEndpoint,
				syndicationTargets: () => kit.all(SYNDICATION_TARGETS),
				async queue(post: SavedPost) {
					const queued = queue ? await queue(post) : true;
					await kit.emit('post.saved', post);
					return queued;
				},
				async enrich(markdown) {
					for (const enricher of kit.all(DOCUMENT_ENRICHERS)) markdown = await enricher(markdown);
					return markdown;
				}
			})(request);
		};
		kit.route(['GET', 'POST', 'OPTIONS'], path, handle);
		// The same endpoint as tools for AI clients, when an MCP plugin is there to serve them.
		// Each call carries the caller's own token, so Micropub checks its scopes as for any client.
		kit.provide(MCP_TOOLS, caller => micropubMcpTools(async (query, init = {}) =>
			handle(new Request(`${kit.origin}${path}${query}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: caller.authorization } }))));
		if (!media) return;
		kit.route(['POST', 'OPTIONS'], mediaEndpoint, request => {
			const auth = kit.use(AUTH);
			return createMediaHandler(auth ? { auth, media } : undefined)(request);
		});
		kit.route(['GET', 'HEAD'], `${mediaPath}*`, (request, route) => serveMedia(request, route.rest, media));
	}
});
export default micropub;
