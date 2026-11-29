/**
 * WebSub publishing. The site's feeds name a hub (rel="hub"); when a feed changes, this
 * plugin tells the hub, which fetches the feed and pushes new posts to subscribed readers.
 *
 * It reads the feeds from the live site, so it sees exactly what readers would, and it pings
 * only when they differ from what it last told the hub about.
 */
import { definePlugin, type BlobStore } from '@otso/core';

export type WebSubResult = { status: 'unchanged' } | { status: 'pinged'; feeds: number };
export interface WebSubConfig { origin: string; hub: string; feeds: string[]; state: BlobStore }

const STATE_KEY = 'websub/feeds.json';

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Fingerprint of every feed, so a change to any of them is noticed. */
async function feedsFingerprint(config: WebSubConfig, fetcher: typeof fetch): Promise<string> {
	const bodies = await Promise.all(config.feeds.map(async path => {
		const response = await fetcher(new URL(path, config.origin).href, { cache: 'no-store', redirect: 'manual' });
		if (!response.ok) throw new Error(`Feed ${path} returned ${response.status}`);
		return `${path}\n${await response.text()}`;
	}));
	return sha256(bodies.join('\n'));
}

/** Tell the hub that each feed changed (WebSub section 7, hub.mode=publish). */
export async function pingHub(config: Pick<WebSubConfig, 'origin' | 'hub' | 'feeds'>, fetcher: typeof fetch = fetch): Promise<number> {
	await Promise.all(config.feeds.map(async path => {
		const body = new URLSearchParams({ 'hub.mode': 'publish', 'hub.url': new URL(path, config.origin).href });
		const response = await fetcher(config.hub, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
		if (!response.ok) throw new Error(`Hub answered ${response.status} for ${path}`);
	}));
	return config.feeds.length;
}

/** Ping the hub once per feed change. Nothing is saved unless every ping succeeded, so a failure retries next run. */
export async function publishFeedUpdates(config: WebSubConfig, fetcher: typeof fetch = fetch): Promise<WebSubResult> {
	const fingerprint = await feedsFingerprint(config, fetcher);
	const stored = await config.state.get(STATE_KEY);
	const previous = stored ? (await stored.json<{ fingerprint?: string }>()).fingerprint : undefined;
	if (previous === fingerprint) return { status: 'unchanged' };
	const feeds = await pingHub(config, fetcher);
	await config.state.put(STATE_KEY, JSON.stringify({ fingerprint, pingedAt: new Date().toISOString() }), { contentType: 'application/json' });
	return { status: 'pinged', feeds };
}

export interface WebSubSettings { hub: string; feeds: string[]; everyMinutes: number }

export const websub = definePlugin<WebSubSettings>({
	manifest: {
		id: 'websub', kind: 'notifier', version: '0.1.0', name: 'WebSub',
		description: 'Tells a WebSub hub when the site\'s feeds change, so subscribed readers get new posts at once.',
		// The hub's host comes from settings.
		capabilities: ['blob:state', 'net:*', 'cron'],
		settings: {
			hub: { type: 'url', title: 'Hub', description: 'The hub your feeds name with rel="hub", such as https://hub.example.com/.' },
			feeds: { type: 'string[]', title: 'Feed paths', description: 'Each feed on the site, such as /feed.xml.' },
			everyMinutes: { type: 'number', title: 'Minutes between checks', default: 5 }
		},
		provides: { tasks: ['ping'], websub: ['publish'] }
	},
	setup(kit) {
		const { hub, feeds, everyMinutes } = kit.settings;
		if (new URL(hub).protocol !== 'https:') throw new Error('websub hub must be https');
		if (!feeds.length || feeds.some(path => !path.startsWith('/') || path.startsWith('//'))) throw new Error('websub feeds must be paths on the site, each starting with /');
		const config: WebSubConfig = { origin: kit.origin, hub, feeds, state: kit.blob('state') };
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => kit.fetch(String(input), init)) as typeof fetch;
		kit.task('ping', { everyMinutes, outbound: true }, () => publishFeedUpdates(config, fetcher));
	}
});
export default websub;
