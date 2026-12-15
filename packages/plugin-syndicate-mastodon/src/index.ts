/**
 * Posts to one Mastodon account. You connect it by signing in to the instance from your
 * account page, or give it an access token you make on the instance (Preferences,
 * Development, New application, with `write:statuses`, `write:media`, `write:favourites` and `read:search`), or both: the
 * token is then the fallback when the connection stops working.
 *
 * Mastodon remembers an Idempotency-Key for an hour, so a retry inside that hour cannot
 * post twice. After 45 minutes without a known outcome the send stops and asks for a look.
 */
import {
	CONNECTIONS, DeliveryError, MASTODON_ACCESS, SYNDICATION_TARGETS, SYNDICATORS, checkDeliveryResponse, definePlugin, graphemeCount, mediaForPart, partKey, publicUrl, safePublicFetch, syndicationThread,
	type Connection, type PhotoLimits, type PreparedPhoto, type PublicFetcher, type SentPart, type SyndicationPost, type Syndicator, type ThreadProgress
} from '@otso/core';
import {
	MastodonOAuthRefused, connectionStatus, disconnect, finishConnect, mastodonCredentials, mastodonFallback, mastodonOAuthConfig, notePosted, noteRefused, refusable, startConnect,
	type MastodonAccount
} from './oauth';

export {
	MASTODON_SCOPE, MastodonOAuthRefused, connectionStatus, disconnect, finishConnect, mastodonCredentials, mastodonOAuthConfig, startConnect,
	type MastodonAccount, type MastodonConnection, type MastodonCredentials, type MastodonOAuthConfig
} from './oauth';

/** Mastodon's defaults: four attachments, 16 MB images, 1,500-character descriptions. */
export const MASTODON_PHOTOS: PhotoLimits = { count: 4, alt: 1500, bytes: 16 * 1024 * 1024, types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'] };
export const MASTODON_CHARACTERS = 500;
/** Mastodon counts every link as 23 characters, and a mention without its domain. */
export function mastodonLength(text: string): number {
	return graphemeCount(text.replace(/https?:\/\/[^\s]+/g, 'x'.repeat(23)).replace(/@([\w.-]+)@[\w.-]+/g, '@$1'));
}
const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

/** The instance a setting names, as a public HTTPS origin. */
export function instanceOrigin(value: string): string {
	const url = publicUrl(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
	if (url.pathname !== '/' || url.search || url.hash) throw new DeliveryError('The Mastodon instance must be an HTTPS origin, such as https://mastodon.example', false);
	return url.origin;
}

/** Upload photos to Mastodon with their descriptions, waiting for any still processing. */
export async function uploadMastodonMedia(base: string, token: string, photos: PreparedPhoto[], fetcher: PublicFetcher, wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))): Promise<string[]> {
	const ids: string[] = [];
	for (const [index, photo] of photos.entries()) {
		const form = new FormData();
		form.append('file', new Blob([photo.bytes], { type: photo.type }), `photo-${index + 1}.${extensions[photo.type] ?? 'jpg'}`);
		if (photo.alt) form.append('description', photo.alt);
		const response = await fetcher(base + '/api/v2/media', { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${token}` }, body: form });
		checkDeliveryResponse(response);
		let media: { id?: unknown; url?: unknown };
		try { media = await response.json() as typeof media; } catch { throw new DeliveryError('Invalid Mastodon media response', true); }
		if (typeof media.id !== 'string' || !/^[\w-]+$/.test(media.id)) throw new DeliveryError('Mastodon did not return a media id', true);
		// 202 means Mastodon is still processing; a status cannot attach it until it has a URL.
		for (let attempt = 0; response.status === 202 && !media.url && attempt < 10; attempt++) {
			await wait(1000);
			const check = await fetcher(`${base}/api/v1/media/${media.id}`, { redirect: 'manual', headers: { authorization: `Bearer ${token}` } });
			if (check.status === 206) continue;
			checkDeliveryResponse(check);
			media = await check.json() as typeof media;
		}
		ids.push(media.id as string);
	}
	return ids;
}

/**
 * Whether an address looks like one fediverse post: Mastodon and GoToSocial (`/@name/123`,
 * `/@name@host/123`, `/users/name/statuses/123`), Pleroma and Akkoma (`/notice/…`, `/objects/…`)
 * and Misskey (`/notes/…`). Bluesky links never are.
 */
export function fediversePostAddress(value: string): boolean {
	let url: URL; try { url = new URL(value); } catch { return false; }
	if (url.protocol !== 'https:' || url.username || url.password || /(^|\.)bsky\.app$/.test(url.hostname)) return false;
	return /^\/@[^/]+\/(?:statuses\/)?[A-Za-z0-9]+\/?$/.test(url.pathname) || /^\/users\/[^/]+\/statuses\/[A-Za-z0-9]+\/?$/.test(url.pathname) || /^\/(?:notice|objects|notes)\/[A-Za-z0-9-]+\/?$/.test(url.pathname);
}

/** Like (favourite) or boost a post by its address, which the instance looks up, fetching it from its home server if need be. */
async function sendMastodonActivity(base: string, token: string, post: SyndicationPost, send: PublicFetcher): Promise<string> {
	const headers = { authorization: `Bearer ${token}` };
	const search = new URL(base + '/api/v2/search');
	search.search = new URLSearchParams({ q: post.activity!.url, type: 'statuses', resolve: 'true', limit: '1' }).toString();
	const found = await send(search.href, { redirect: 'manual', headers });
	checkDeliveryResponse(found);
	let result: { statuses?: { id?: unknown; url?: unknown; uri?: unknown }[] };
	try { result = await found.json() as typeof result; } catch { throw new DeliveryError('Invalid Mastodon search response', true); }
	const status = result.statuses?.[0];
	if (!status || typeof status.id !== 'string' || !/^[\w-]+$/.test(status.id)) throw new DeliveryError('Mastodon could not find that post', false);
	const action = post.activity!.kind === 'like' ? 'favourite' : 'reblog';
	// Both are safe to repeat: a second favourite or boost of the same post changes nothing.
	const response = await send(`${base}/api/v1/statuses/${status.id}/${action}`, { method: 'POST', redirect: 'manual', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: action === 'reblog' ? new URLSearchParams({ visibility: 'public' }) : undefined });
	checkDeliveryResponse(response);
	await response.body?.cancel().catch(() => undefined);
	// A like has no page of its own: the copy is the post as this instance shows it.
	const shown = typeof status.url === 'string' ? status.url : typeof status.uri === 'string' ? status.uri : post.activity!.url;
	try { return publicUrl(shown).href; } catch { return post.activity!.url; }
}

/**
 * Send a post, or a thread as one reply chain. With progress, every sent post is saved before
 * the next goes out, and a retry continues after the last saved one.
 */
export async function sendToMastodon(configured: MastodonAccount, post: SyndicationPost, fetcher: PublicFetcher, progress?: ThreadProgress, characters = MASTODON_CHARACTERS): Promise<string> {
	if (!post.idempotencyKey || !Number.isFinite(Date.parse(post.published))) throw new DeliveryError('Invalid publication metadata', false);
	if (post.activity && fediversePostAddress(post.activity.url)) {
		// A like or boost of a fediverse post is made on the instance, not written out as text.
		let account = await mastodonCredentials(configured, Date.now, fetcher);
		for (;;) try {
			const url = await sendMastodonActivity(instanceOrigin(account.instance), account.token, post, account.auth === 'oauth' ? refusable(fetcher) : fetcher);
			await notePosted(configured, account).catch(() => undefined);
			return url;
		} catch (error) {
			if (!(error instanceof MastodonOAuthRefused) || account.auth !== 'oauth') throw error;
			await noteRefused(configured, error);
			account = await mastodonFallback(configured, error.message, Date.now, fetcher);
		}
	}
	const texts = syndicationThread(post, { characters, count: mastodonLength });
	const parts: SentPart[] = [...(progress?.parts ?? [])].slice(0, texts.length);
	let account = await mastodonCredentials(configured, Date.now, fetcher);
	for (let index = parts.length; index < texts.length; index++) {
		const base = instanceOrigin(account.instance);
		// With the connection's token, a refusal is caught below and the token from settings takes over.
		const send = account.auth === 'oauth' ? refusable(fetcher) : fetcher;
		try {
			const body = new URLSearchParams({ status: texts[index], visibility: 'public' });
			if (index) body.set('in_reply_to_id', parts[index - 1].id);
			// Text is checked before photos upload, so a draft that is too long uploads nothing.
			const media = mediaForPart(post, index, texts.length);
			for (const id of media.length ? await uploadMastodonMedia(base, account.token, media, send) : []) body.append('media_ids[]', id);
			const response = await send(base + '/api/v1/statuses', { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${account.token}`, 'content-type': 'application/x-www-form-urlencoded', 'Idempotency-Key': partKey(post.idempotencyKey, index) }, body });
			checkDeliveryResponse(response);
			let result: { url?: unknown; id?: unknown }; try { result = await response.json() as { url?: unknown; id?: unknown }; } catch { throw new DeliveryError('Invalid Mastodon response', true); }
			if (typeof result.url !== 'string') throw new DeliveryError('Mastodon did not return a canonical URL', true);
			const statusUrl = publicUrl(result.url);
			// The instance's web domain serves both the API and its status pages.
			if (statusUrl.origin !== base) throw new DeliveryError('Mastodon returned an unexpected status origin', false);
			if (index < texts.length - 1 && typeof result.id !== 'string') throw new DeliveryError('Mastodon did not return a status id', true);
			parts.push({ url: statusUrl.href, id: typeof result.id === 'string' ? result.id : '' });
		} catch (error) {
			// Refused mid-send: idempotency keys belong to the account, so the other token cannot post it twice.
			if (!(error instanceof MastodonOAuthRefused) || account.auth !== 'oauth') throw error;
			await noteRefused(configured, error);
			account = await mastodonFallback(configured, error.message, Date.now, fetcher);
			index--; continue;
		}
		if (texts.length > 1) await progress?.save(parts);
	}
	await notePosted(configured, account).catch(() => undefined);
	return parts[0].url;
}

export interface MastodonSettings { instance: string; token?: string; signIn: boolean; characters?: number }

export const mastodonSyndicator = definePlugin<MastodonSettings>({
	manifest: {
		id: 'syndicate-mastodon', kind: 'syndicator', version: '0.2.0', name: 'Mastodon',
		description: 'Posts to a Mastodon account with a link back, photos with alt text, and threads. Likes and reposts of fediverse posts are made as real favourites and boosts.',
		// The instance's host comes from settings.
		capabilities: ['blob:state', 'net:*', 'secrets:read'],
		settings: {
			instance: { type: 'url', title: 'Instance', description: 'The address you sign in at, such as https://mastodon.example.' },
			characters: { type: 'number', title: 'Characters per post', optional: true, description: 'The most one post can hold on your instance. Mastodon allows 500; some instances allow more. Apps show counts against it.' },
			signIn: { type: 'boolean', title: 'Connect by signing in', default: true, description: 'Offers a Connect button on your account page, which needs the IndieAuth server plugin. Turn off to use only the access token.' },
			token: { type: 'secret', title: 'Access token', optional: true, description: 'From Preferences, Development, New application, with write:statuses, write:media, write:favourites and read:search. Not needed once you have connected by signing in; kept as the fallback if you set both.' }
		},
		provides: { syndicateTo: ['mastodon'], slots: ['syndicators', 'syndication-targets', 'connections', 'mastodon-access'] }
	},
	setup(kit) {
		const instance = instanceOrigin(kit.settings.instance);
		const token = kit.settings.token?.trim() || undefined;
		const characters = kit.settings.characters ?? MASTODON_CHARACTERS;
		if (!Number.isInteger(characters) || characters < 1) throw new Error('syndicate-mastodon characters must be a positive whole number');
		if (!kit.settings.signIn && !token) throw new Error('syndicate-mastodon needs an access token when signing in is turned off');
		const oauth = kit.settings.signIn ? mastodonOAuthConfig(kit.me, kit.blob('state'), instance) : undefined;
		const account: MastodonAccount = { instance, ...(token ? { token } : {}), ...(oauth ? { oauth } : {}) };
		// Every request of the sign-in is checked against private address ranges, and goes through the kit.
		const fetcher: PublicFetcher = (url, init) => safePublicFetch(url, init, ((input: RequestInfo | URL, options?: RequestInit) => kit.fetch(String(input), options)) as typeof fetch);
		const syndicator: Syndicator = {
			id: 'mastodon', name: 'Mastodon', photos: MASTODON_PHOTOS, retryWindowMs: 45 * 60_000,
			origins: () => [instance],
			send: (post, options) => sendToMastodon(account, post, options.fetcher, options.progress, characters)
		};
		kit.provide(SYNDICATORS, syndicator);
		kit.provide(SYNDICATION_TARGETS, { id: 'mastodon', name: 'Mastodon', limits: { characters, 'link-length': 23 } });
		kit.provide(MASTODON_ACCESS, { instance, token: () => mastodonCredentials(account, Date.now, fetcher).then(found => found.token, () => undefined) });
		if (oauth) {
			const connection: Connection = {
				id: 'mastodon', name: 'Mastodon',
				async status() {
					const status = await connectionStatus(oauth, !!token);
					return {
						connected: status.connected, ...(status.account ? { account: status.account } : {}), ...(status.accountUrl ? { accountUrl: status.accountUrl } : {}),
						...(status.connectedAt ? { connectedAt: status.connectedAt } : {}), ...(status.lastPostAt ? { lastUsedAt: status.lastPostAt } : {}),
						...(status.broken ? { problem: status.broken.reason } : {}),
						...(status.fallback ? { note: 'The access token from settings was used instead.' } : !status.connected && token ? { note: 'Posts are sent with the access token from settings.' } : {})
					};
				},
				connect: binding => startConnect(oauth, binding, fetcher),
				finish: async (query, binding) => { await finishConnect(oauth, query, binding, fetcher); },
				disconnect: () => disconnect(oauth, fetcher)
			};
			kit.provide(CONNECTIONS, connection);
		}
	}
});
export default mastodonSyndicator;
