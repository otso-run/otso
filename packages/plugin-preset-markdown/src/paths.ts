/**
 * The file and address layout of this preset:
 *
 *   file     <folder>/<YYYY-MM-DD>-<slug>.md     notes/2026-11-06-hello.md
 *   address  /<YYYY>/<MM>/<DD>/<slug>/           /2026/11/06/hello/
 *
 * The folder is the post type's plural. This is the layout IndieKit writes for Eleventy-style
 * sites, so a repository that started there can be used as it is.
 */

/** Each post type's content folder. */
export const POST_TYPE_PLURALS: Record<string, string> = {
	note: 'notes', article: 'articles', bookmark: 'bookmarks', photo: 'photos', video: 'videos', audio: 'audio',
	reply: 'replies', media: 'media', like: 'likes', repost: 'reposts', quotation: 'quotations', rsvp: 'rsvps',
	event: 'events', checkin: 'checkins', venue: 'venues', review: 'reviews', itinerary: 'itineraries',
	food: 'foods', drink: 'drinks', read: 'reads', watch: 'watches', listen: 'listens', play: 'plays', jam: 'jams',
	collection: 'collections', issue: 'issues', exercise: 'exercises', recipe: 'recipes'
};
export const PLURAL_TO_SINGULAR: Record<string, string> = Object.fromEntries(Object.entries(POST_TYPE_PLURALS).map(([type, folder]) => [folder, type]));
const folders = new Set(Object.values(POST_TYPE_PLURALS));

export interface PostParams { year: string; month: string; day: string; slug: string }

export function validPostParams({ year, month, day, slug }: PostParams): boolean {
	if (!/^\d{4}$/.test(year) || !/^\d{2}$/.test(month) || !/^\d{2}$/.test(day)) return false;
	// Keep each URL segment a filename segment, including Unicode slugs.
	if (!slug || slug === '.' || slug === '..' || /[/\\\u0000-\u001f\u007f]/.test(slug)) return false;
	const date = `${year}-${month}-${day}`;
	const parsed = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/** Whether a store path is a post file of this preset. Given to the content store as its path rule. */
export function validContentPath(path: string): boolean {
	const match = path.match(/^([^/]+)\/(\d{4})-(\d{2})-(\d{2})-(.+)\.md$/u);
	return !!match && folders.has(match[1]) && !/[%?#]/.test(path) && validPostParams({ year: match[2], month: match[3], day: match[4], slug: match[5] });
}

/** A post's address segment, as editors accept it: letters, numbers and hyphens. */
export const SLUG_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}-]{0,119}$/u;

/** Turns typed text into a slug: "My Trip, Day 2" becomes "my-trip-day-2". */
export function slugify(value: string, max = 120): string {
	return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+/, '').slice(0, max).replace(/-+$/, '');
}

/** The path of a post on a date with a slug, such as /2026/11/14/old-slug/. */
export function postPath(date: string, slug: string): string {
	return `/${date.slice(0, 4)}/${date.slice(5, 7)}/${date.slice(8, 10)}/${slug}/`;
}

/** A post's path on the site. The date is read from the timestamp's own text, so it stays the local date. */
export function getPostPermalink(post: { date: string; slug: string }): string {
	const match = post.date.match(/^(\d{4})-(\d{2})-(\d{2})/);
	if (match) return `/${match[1]}/${match[2]}/${match[3]}/${post.slug}/`;
	const date = new Date(post.date);
	return `/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${String(date.getUTCDate()).padStart(2, '0')}/${post.slug}/`;
}

/**
 * Where a post moved when its slug changed. A post that still lives at this
 * address wins, so an old slug can be reused by a newer post.
 */
export function movedPost<T extends { date: string; slug: string; previousUrls?: string[] }>(posts: T[], { year, month, day, slug }: PostParams): T | undefined {
	const path = `/${year}/${month}/${day}/${slug}/`;
	if (posts.some(post => getPostPermalink(post) === path)) return;
	return posts.find(post => post.previousUrls?.includes(path));
}
