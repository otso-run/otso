/**
 * Posts to one Mastodon account with an access token you make on the instance
 * (Preferences, Development, New application, with `write:statuses` and `write:media`).
 *
 * Mastodon remembers an Idempotency-Key for an hour, so a retry inside that hour cannot
 * post twice. After 45 minutes without a known outcome the send stops and asks for a look.
 */
import {
	DeliveryError, SYNDICATION_TARGETS, SYNDICATORS, checkDeliveryResponse, definePlugin, graphemeCount, mediaForPart, partKey, publicUrl, syndicationThread,
	type PhotoLimits, type PreparedPhoto, type PublicFetcher, type SentPart, type SyndicationPost, type Syndicator, type ThreadProgress
} from '@otso/core';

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
 * Send a post, or a thread as one reply chain. With progress, every sent post is saved before
 * the next goes out, and a retry continues after the last saved one.
 */
export async function sendToMastodon(account: { instance: string; token: string }, post: SyndicationPost, fetcher: PublicFetcher, progress?: ThreadProgress): Promise<string> {
	if (!post.idempotencyKey || !Number.isFinite(Date.parse(post.published))) throw new DeliveryError('Invalid publication metadata', false);
	const texts = syndicationThread(post, { characters: MASTODON_CHARACTERS, count: mastodonLength });
	const parts: SentPart[] = [...(progress?.parts ?? [])].slice(0, texts.length);
	const base = instanceOrigin(account.instance);
	for (let index = parts.length; index < texts.length; index++) {
		const body = new URLSearchParams({ status: texts[index], visibility: 'public' });
		if (index) body.set('in_reply_to_id', parts[index - 1].id);
		// Text is checked before photos upload, so a draft that is too long uploads nothing.
		const media = mediaForPart(post, index, texts.length);
		for (const id of media.length ? await uploadMastodonMedia(base, account.token, media, fetcher) : []) body.append('media_ids[]', id);
		const response = await fetcher(base + '/api/v1/statuses', { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${account.token}`, 'content-type': 'application/x-www-form-urlencoded', 'Idempotency-Key': partKey(post.idempotencyKey, index) }, body });
		checkDeliveryResponse(response);
		let result: { url?: unknown; id?: unknown }; try { result = await response.json() as { url?: unknown; id?: unknown }; } catch { throw new DeliveryError('Invalid Mastodon response', true); }
		if (typeof result.url !== 'string') throw new DeliveryError('Mastodon did not return a canonical URL', true);
		const statusUrl = publicUrl(result.url);
		// The instance's web domain serves both the API and its status pages.
		if (statusUrl.origin !== base) throw new DeliveryError('Mastodon returned an unexpected status origin', false);
		if (index < texts.length - 1 && typeof result.id !== 'string') throw new DeliveryError('Mastodon did not return a status id', true);
		parts.push({ url: statusUrl.href, id: typeof result.id === 'string' ? result.id : '' });
		if (texts.length > 1) await progress?.save(parts);
	}
	return parts[0].url;
}

export const mastodonSyndicator = definePlugin<{ instance: string; token: string }>({
	manifest: {
		id: 'syndicate-mastodon', kind: 'syndicator', version: '0.1.0', name: 'Mastodon',
		description: 'Posts to a Mastodon account with a link back, photos with alt text, and threads.',
		// The instance's host comes from settings.
		capabilities: ['net:*', 'secrets:read'],
		settings: {
			instance: { type: 'url', title: 'Instance', description: 'The address you sign in at, such as https://mastodon.example.' },
			token: { type: 'secret', title: 'Access token', description: 'From Preferences, Development, New application, with write:statuses and write:media.' }
		},
		provides: { syndicateTo: ['mastodon'], slots: ['syndicators', 'syndication-targets'] }
	},
	setup(kit) {
		const instance = instanceOrigin(kit.settings.instance);
		const account = { instance, token: kit.settings.token };
		const syndicator: Syndicator = {
			id: 'mastodon', name: 'Mastodon', photos: MASTODON_PHOTOS, retryWindowMs: 45 * 60_000,
			origins: () => [instance],
			send: (post, options) => sendToMastodon(account, post, options.fetcher, options.progress)
		};
		kit.provide(SYNDICATORS, syndicator);
		kit.provide(SYNDICATION_TARGETS, { id: 'mastodon', name: 'Mastodon', limits: { characters: MASTODON_CHARACTERS, 'link-length': 23 } });
	}
});
export default mastodonSyndicator;
