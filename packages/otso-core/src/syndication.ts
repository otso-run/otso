/**
 * What a syndicator plugin provides, and the text rules every network shares.
 * A syndicator sends a post (or a thread) to one network and returns the copy's address.
 * The delivery plugin decides when to call it, and keeps the receipts.
 */
import { defineSlot } from './kit';
import { DeliveryError, publicUrl, type PublicFetcher } from './public-fetch';
import { LINK_PLACEHOLDER, maxThreadPosts } from './syndication-thread';

/** A photo of the post, as chosen for a social copy. */
export interface SyndicationPhoto { url: string; alt: string;
	/** The post of a thread it goes on, counted from 0; the first when left out. */
	post?: number }
/** A photo read and fitted to one network's limits, ready to upload. */
export interface PreparedPhoto { bytes: Uint8Array<ArrayBuffer>; type: string; alt: string; width?: number; height?: number; post?: number }
/** What a network takes with a post. */
export interface PhotoLimits { count: number; alt: number; bytes: number; types: string[] }

/** A like or repost of one address, which a network that holds that post can make natively. */
export interface SocialActivity { kind: 'like' | 'repost'; url: string }
export interface SyndicationPost { url: string; text: string; title?: string; published: string; idempotencyKey: string; draft?: string;
	/** The post likes or reposts this address: a syndicator that finds it on its network likes or reposts it there instead of posting text. */
	activity?: SocialActivity;
	/** A reviewed thread: each entry is one post, sent as a reply to the one before. */
	thread?: string[];
	/** Photos fitted to this network, uploaded with their alt text, each on the post of the thread it names. */
	media?: PreparedPhoto[] }
/** One sent post of a thread: its public URL, and what a reply to it needs. */
export interface SentPart { url: string; id: string; cid?: string }
/** Resume state for a thread: parts already sent, saved before the next one goes out. */
export interface ThreadProgress { parts: SentPart[]; save(parts: SentPart[]): Promise<void> }

export interface Syndicator {
	/** The id in `mp-syndicate-to` and in a post's `syndicationTargets`, such as `mastodon`. */
	id: string;
	name: string;
	photos: PhotoLimits;
	/**
	 * How long the network remembers an idempotency key. After that long from the first attempt
	 * an unknown outcome is never retried, so a slow failure cannot post twice. Leave out when a
	 * retry rewrites the same record.
	 */
	retryWindowMs?: number;
	/** Origins of the network's post links, so a post that already links a copy is not sent again. */
	origins(): string[];
	/** Send a post or thread. Returns the first post's URL, which stands for the thread. */
	send(post: SyndicationPost, options: { fetcher: PublicFetcher; progress?: ThreadProgress }): Promise<string>;
}
export const SYNDICATORS = defineSlot<Syndicator>('syndicators', { multiple: true });

export function checkDeliveryResponse(response: Response): void {
	if (!response.ok) throw new DeliveryError(`Delivery HTTP ${response.status}`, response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500);
}

/**
 * One key per social post. Bluesky links name the same post by DID or by handle
 * (bsky.app/profile/did:plc:…/post/X and bsky.app/profile/example.com/post/X),
 * so they compare by record key; other links compare by URL.
 */
export function syndicationKey(url: string): string {
	try {
		const link = new URL(url);
		const bluesky = link.origin === 'https://bsky.app' && link.pathname.match(/^\/profile\/[^/]+\/post\/([^/]+)\/?$/);
		return bluesky ? `bsky:${bluesky[1]}` : link.href.replace(/\/$/, '');
	} catch { return url; }
}

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** Characters as a reader sees them. */
export function graphemeCount(text: string): number { return Array.from(segmenter.segment(text)).length; }
const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), part => part.segment);

export interface TextLimits { characters: number; bytes?: number;
	/** How the network counts a draft's length, when not by graphemes (Mastodon counts every link as 23). */
	count?: (text: string) => number }

/** The text of one social post: a reviewed draft as written, or the post's text cut to fit with a link back. */
export function syndicationText(post: SyndicationPost, limits: TextLimits): string {
	const byteLimit = limits.bytes ?? Infinity, count = limits.count ?? graphemeCount;
	if (post.draft !== undefined) {
		if (!post.draft.trim() || count(post.draft) > limits.characters || new TextEncoder().encode(post.draft).length > byteLimit) throw new DeliveryError('Draft exceeds provider length limit or is empty', false);
		return post.draft;
	}
	const link = publicUrl(post.url).href;
	if (graphemes(link).length > limits.characters || new TextEncoder().encode(link).length > byteLimit) throw new DeliveryError('Canonical link exceeds provider length limit', false);
	const source = [post.title, post.text].filter(Boolean).join('\n\n').trim();
	const chars = graphemes(source); const originalLength = chars.length; const encoder = new TextEncoder();
	while (chars.length) {
		const suffix = chars.length < originalLength ? '…' : '';
		const text = chars.join('') + suffix + '\n\n' + link;
		if (graphemes(text).length <= limits.characters && encoder.encode(text).length <= byteLimit) return text;
		chars.pop();
	}
	return link;
}

/**
 * Written text can name the post's address as `{link}`, since a client writing it before the post
 * exists doesn't know the address yet. A `{link}` that ends the last post and makes it too long
 * moves to a post of its own, as a split would have put it.
 */
export function expandLinks(posts: string[], url: string, limits: TextLimits): string[] {
	if (!posts.some(text => text.includes(LINK_PLACEHOLDER))) return posts;
	const link = publicUrl(url).href, count = limits.count ?? graphemeCount, bytes = limits.bytes ?? Infinity;
	const fits = (text: string) => count(text) <= limits.characters && new TextEncoder().encode(text).length <= bytes;
	const expanded = posts.map(text => text.split(LINK_PLACEHOLDER).join(link));
	const last = posts.length - 1;
	if (fits(expanded[last]) || !posts[last].trimEnd().endsWith(LINK_PLACEHOLDER) || posts.length >= maxThreadPosts) return expanded;
	const before = posts[last].trimEnd().slice(0, -LINK_PLACEHOLDER.length).trimEnd().split(LINK_PLACEHOLDER).join(link);
	return before ? [...expanded.slice(0, last), before, link] : expanded;
}

/** The posts to send: an edited thread, or one post (an edited draft or the generated text). */
export function syndicationThread(post: SyndicationPost, limits: TextLimits): string[] {
	const written = post.thread && post.thread.length > 1 ? post.thread : post.draft !== undefined ? [post.draft] : undefined;
	if (!written) return [syndicationText(post, limits)];
	if (written.length > maxThreadPosts) throw new DeliveryError('Thread has too many posts', false);
	return expandLinks(written, post.url, limits).map(draft => syndicationText({ ...post, draft }, limits));
}

/** A thread post's photos: those naming it, with any past the end on the last post. */
export const mediaForPart = (post: SyndicationPost, index: number, count: number): PreparedPhoto[] => (post.media ?? []).filter(photo => Math.min(photo.post ?? 0, count - 1) === index);
/** The first post keeps the job's key; later posts of a thread add their position. */
export const partKey = (key: string, index: number): string => index ? `${key}:${index}` : key;
