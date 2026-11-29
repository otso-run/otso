/**
 * Delivery as a plugin: it takes the publication queue slot, so Micropub hands it every saved
 * post, and it works the queue on a schedule. Syndicator plugins do the sending to networks.
 */
import { CONTENT_STORE, MEDIA_STORE, PUBLICATION_QUEUE, SYNDICATORS, definePlugin, safePublicFetch, type PublicFetcher } from '@otso/core';
import { processPublishing, queuePublication, type DeliveryConfig } from './delivery';

export * from './delivery';
export * from './publication';
export * from './photos';
export * from './photo-properties';
export { discoverWebmention, sendWebmention } from './webmention';

export interface DeliverySettings { publicCheck: string; manifestPath: string; everyMinutes: number }

export const delivery = definePlugin<DeliverySettings>({
	manifest: {
		id: 'delivery', kind: 'notifier', version: '0.1.0', name: 'Delivery',
		description: 'Sends Webmentions for published posts and hands them to syndicators, from a durable queue.',
		// Webmention targets are whatever a post links to.
		capabilities: ['blob:state', 'net:*', 'posts:read', 'posts:write', 'media:read', 'cron', 'events:emit'],
		settings: {
			publicCheck: { type: 'string', title: 'How to tell a post is live', default: 'revision', description: '"revision" waits for the page to carry the post\'s revision in <meta name="publishing-revision">. "reachable" only waits for the page to answer.' },
			manifestPath: { type: 'string', title: 'Publication manifest path', default: '/publishing.json', description: 'Where the site publishes its list of public posts. Leave empty when the site has none.' },
			everyMinutes: { type: 'number', title: 'Minutes between delivery runs', default: 1 }
		},
		provides: { slots: ['publication-queue'], tasks: ['deliver'], webmention: ['send'] }
	},
	setup(kit) {
		const { publicCheck, manifestPath, everyMinutes } = kit.settings;
		if (publicCheck !== 'revision' && publicCheck !== 'reachable') throw new Error('delivery publicCheck must be "revision" or "reachable"');
		if (manifestPath && !manifestPath.startsWith('/')) throw new Error('delivery manifestPath must start with /');
		const state = kit.blob('state');
		const warn = (event: string) => { void kit.emit('delivery.warning', { event }); };
		// Every outbound request is checked against private address ranges, and goes through the kit.
		const publicFetch: PublicFetcher = (url, init) => safePublicFetch(url, init, ((input: RequestInfo | URL, options?: RequestInit) => kit.fetch(String(input), options)) as typeof fetch);
		kit.provide(PUBLICATION_QUEUE, post => queuePublication({ me: kit.me, state, warn }, post));
		kit.task('deliver', { everyMinutes, outbound: true }, time => {
			// The run's clock starts at the scheduled time and then advances with the real one.
			const offset = time.getTime() - Date.now();
			const now = () => Date.now() + offset;
			const store = kit.use(CONTENT_STORE);
			if (!store) return { processed: 0, failed: 0, skipped: 'no content store' };
			const config: DeliveryConfig = {
				me: kit.me, state, store, syndicators: () => kit.all(SYNDICATORS), media: kit.use(MEDIA_STORE), images: kit.platform.images,
				publicCheck, manifestPath: manifestPath || undefined, warn
			};
			return processPublishing(config, { publicFetch, now });
		});
	}
});
export default delivery;
