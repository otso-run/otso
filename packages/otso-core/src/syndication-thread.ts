/**
 * The syndication thread as post properties, shared by Micropub clients and the syndicate page.
 * See specs/protocols/micropub-syndication-threads.md.
 */
import type { Json, Properties } from './mf2';
import type { SyndicationTarget } from './slots';

/** Longest thread one send accepts. */
export const maxThreadPosts = 20;

/** The posts of the social copy, in order; each later one replies to the one before. */
export const THREAD_PROPERTY = 'syndication-thread';
/** A thread for one network only, such as `syndication-thread-bluesky`; it wins over the shared one there. */
export const TARGET_THREAD_PREFIX = `${THREAD_PROPERTY}-`;
export const targetThreadProperty = (target: string): string => TARGET_THREAD_PREFIX + target;
/** Stands for the post's address in written text, which a client writing a new post doesn't know yet. */
export const LINK_PLACEHOLDER = '{link}';
/** Parallel to `photo`: which post of the thread each photo goes on, counted from 0. */
export const PHOTO_POST_PROPERTY = 'syndication-photo-post';
/** Longest text of one post accepted in storage; each network's own limit is checked when sending. */
const maxPostText = 10000;

/**
 * The `q=config` entry that tells clients the endpoint stores threads, and their limits.
 * With `uid`, it also names each target's own thread property, keyed by the target's uid.
 */
export function threadConfig(targets: SyndicationTarget[], uid?: (id: string) => string) {
	return { property: THREAD_PROPERTY, 'photo-property': PHOTO_POST_PROPERTY, 'max-posts': maxThreadPosts, 'max-photos-per-post': 4,
		limits: Object.fromEntries(targets.flatMap(target => target.limits ? [[target.id, target.limits]] : [])),
		...(uid ? { 'target-properties': Object.fromEntries(targets.map(target => [uid(target.id), targetThreadProperty(target.id)])), 'link-placeholder': LINK_PLACEHOLDER } : {}) };
}

/** A photo-post value: a whole number, sent as JSON or as form text. */
function postIndex(value: Json): number | undefined {
	const index = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
	return Number.isInteger(index) && index >= 0 && index < maxThreadPosts ? index : undefined;
}

/** Check thread properties sent by a client. Returns an error message, or nothing when they are valid. */
export function invalidThreadProperty(key: string, values: Json[]): string | undefined {
	if (key === THREAD_PROPERTY || (key.startsWith(TARGET_THREAD_PREFIX) && /^[a-z0-9-]+$/.test(key.slice(TARGET_THREAD_PREFIX.length)))) {
		if (values.length > maxThreadPosts) return `A ${key} has at most ${maxThreadPosts} posts`;
		if (values.some(value => typeof value !== 'string' || !value.trim() || value.length > maxPostText)) return `Each ${key} value is the text of one post`;
	}
	if (key === PHOTO_POST_PROPERTY && values.some(value => postIndex(value) === undefined)) return `Each ${PHOTO_POST_PROPERTY} value is a post number from 0 to ${maxThreadPosts - 1}`;
}

/**
 * The stored thread, when the post has one: the target's own when `target` is given and it has
 * one, else the shared one. A single value is the written text of a one-post copy.
 */
export function storedThread(properties: Record<string, unknown> | undefined, target?: string): string[] | undefined {
	const own = target ? storedThread({ [THREAD_PROPERTY]: properties?.[targetThreadProperty(target)] }) : undefined;
	if (own) return own;
	const values = properties?.[THREAD_PROPERTY];
	const thread = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string' && !!value.trim()).slice(0, maxThreadPosts) : [];
	return thread.length ? thread : undefined;
}

/** Each target's own stored thread, keyed by target id. */
export function storedTargetThreads(properties: Record<string, unknown> | undefined): Record<string, string[]> {
	return Object.fromEntries(Object.keys(properties ?? {}).filter(key => key.startsWith(TARGET_THREAD_PREFIX)).flatMap(key => {
		const target = key.slice(TARGET_THREAD_PREFIX.length);
		const thread = storedThread({ [THREAD_PROPERTY]: properties?.[key] });
		return thread ? [[target, thread]] : [];
	}));
}

/** Each photo's post, in the order of `photo`; missing entries mean the first post. */
export function storedPhotoPosts(properties: Record<string, unknown> | undefined): number[] {
	const values = properties?.[PHOTO_POST_PROPERTY];
	return Array.isArray(values) ? values.map(value => postIndex(value as Json) ?? 0) : [];
}

/** Properties to write for a thread and its photo placement; an empty list removes one. */
export function threadUpdate(thread: string[] | undefined, photoPosts: number[] | undefined): { replace: Properties; delete: string[] } {
	const replace: Properties = {}; const remove: string[] = [];
	if (thread) { if (thread.length > 1) replace[THREAD_PROPERTY] = thread; else remove.push(THREAD_PROPERTY); }
	if (photoPosts) { if (photoPosts.some(Boolean)) replace[PHOTO_POST_PROPERTY] = photoPosts; else remove.push(PHOTO_POST_PROPERTY); }
	return { replace, delete: remove };
}
