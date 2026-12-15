/**
 * A publication is what delivery needs to know about one public post: its address, a revision
 * of what readers see, the links it mentions, and its text for social copies.
 *
 * The site's build and the delivery queue must agree on a post's revision, so both call
 * `publicationRevision`. A site's post template prints it:
 *
 *   <meta name="publishing-revision" content="{revision}">
 *
 * and its build writes `createPublicationManifest(posts, origin)` to `/publishing.json`.
 */
import { fromHtml } from 'hast-util-from-html';
import type { Nodes } from 'hast';
import { marked } from 'marked';
import { storedPhotoPosts, storedTargetThreads, storedThread, type SocialActivity } from '@otso/core';
import { getPostPermalink, isPublicPost, sanitizePublishingHtml, type Post } from '@otso/plugin-preset-markdown';

export interface Publication {
	url: string;
	revision: string;
	targets: string[];
	text: string;
	title?: string;
	published: string;
	syndicateTo: string[];
	sourcePath?: string;
	/** Addresses the post had before its slug changed. They redirect to `url`. */
	previousUrls?: string[];
	/** Photos attached to the post, with their alt text and the thread post each goes on, for social copies. */
	photos?: { url: string; alt: string; post?: number }[];
	/** The social copy as written, from the post's `syndication-thread`: one post's text, or a thread. */
	thread?: string[];
	/** Copies written for one network, from `syndication-thread-<id>`, keyed by syndicator id. */
	threads?: Record<string, string[]>;
	/** The like or repost the post makes, from its first `like-of` or `repost-of`. */
	activity?: SocialActivity;
}

/** Properties whose values are addresses the post responds to; each is a Webmention target. */
const RESPONSE_PROPERTIES = ['in-reply-to', 'like-of', 'repost-of', 'bookmark-of', 'quotation-of', 'mention-of', 'follow-of', 'rsvp-to'];
/** Properties a reader can see on the post, so a change to one is a new revision. */
const VISIBLE_PROPERTIES = ['like-of', 'repost-of', 'rsvp', 'location', 'start', 'end', 'item', 'rating', 'checkin', 'read-of', 'read-status', 'watch-of', 'listen-of', 'play-of', 'audio', 'url', 'quotation-of', 'follow-of'];

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The post's content as sanitized HTML, whatever format it was written in. */
export function contentHtml(post: Pick<Post, 'content' | 'contentFormat'>): string {
	if (post.contentFormat === 'html') return sanitizePublishingHtml(post.content);
	// Plain text has no markup, but an address written out in it is still a link.
	if (post.contentFormat === 'text') return post.content.split(/\n{2,}/).map(part => `<p>${escape(part).replace(/https?:\/\/[^\s<>"]+/g, match => { const url = match.replace(/[.,;:!?)\]]+$/, ''); return `<a href="${url.replace(/"/g, '&quot;')}">${url}</a>${match.slice(url.length)}`; }).replace(/\n/g, '<br>')}</p>`).join('\n');
	return sanitizePublishingHtml(marked.parse(post.content, { async: false, gfm: true }) as string);
}

/** A content revision excludes delivery bookkeeping, so recording a result is not a new send. */
export async function publicationRevision(post: Post): Promise<string> {
	const structured = Object.fromEntries(VISIBLE_PROPERTIES.filter(key => post.properties?.[key] !== undefined).map(key => [key, post.properties![key]]));
	const state = JSON.stringify({
		...(Object.keys(structured).length ? { structured } : {}),
		...(post.microformatType && post.microformatType !== 'h-entry' ? { microformatType: post.microformatType } : {}),
		...(post.channel ? { channel: post.channel } : {}),
		slug: post.slug, type: post.type, date: post.date, title: post.title ?? null,
		content: post.content, contentFormat: post.contentFormat ?? 'markdown', summary: post.summary ?? null,
		category: post.category ?? null, photo: post.photo ?? [], video: post.video ?? [],
		bookmarkOf: post.bookmarkOf ?? null, inReplyTo: post.inReplyTo ?? null,
		draft: !!post.draft, postStatus: post.postStatus ?? 'published',
		visibility: post.visibility ?? 'public', deleted: !!post.deleted
	});
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state));
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** A post's like or repost: the first `like-of`, else the first `repost-of`, as an HTTPS address. */
export function postActivity(properties: Post['properties']): SocialActivity | undefined {
	for (const [key, kind] of [['like-of', 'like'], ['repost-of', 'repost']] as const) {
		const first = properties?.[key]?.[0];
		const value = typeof first === 'object' && first ? (first as { url?: unknown }).url : first;
		if (typeof value !== 'string') continue;
		try { const url = new URL(value); if (url.protocol === 'https:' && !url.username && !url.password) return { kind, url: url.href }; } catch { /* Not an address. */ }
	}
	return undefined;
}

export async function publicationForPost(post: Post, origin: string): Promise<Publication> {
	const site = new URL(origin).origin;
	const tree = fromHtml(contentHtml(post), { fragment: true });
	const targets = new Set<string>();
	function addTarget(value: unknown) {
		if (targets.size >= 32 || typeof value !== 'string') return;
		try {
			const url = new URL(value, site);
			if (url.protocol !== 'https:' || url.origin === site || url.username || url.password) return;
			url.hash = '';
			targets.add(url.href);
		} catch { /* A malformed relationship or link is not a delivery target. */ }
	}
	function read(node: Nodes): string {
		if (node.type === 'text') return node.value;
		if (node.type !== 'element' && node.type !== 'root') return '';
		if (node.type === 'element' && node.tagName === 'a' && typeof node.properties.href === 'string') addTarget(node.properties.href);
		const text = node.children.map(read).join('');
		return node.type === 'element' && ['p', 'div', 'li', 'br', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'pre', 'section', 'article', 'tr'].includes(node.tagName) ? `${text}\n` : text;
	}
	const text = read(tree).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
	const photoPosts = storedPhotoPosts(post.properties);
	const photos = (post.photo ?? []).map((photo, index) => ({ photo, post: photoPosts[index] ?? 0 })).filter(({ photo }) => /^https:\/\//.test(photo.url)).map(({ photo, post }) => ({ url: photo.url, alt: (photo.alt ?? '').replace(/\s+/g, ' ').trim(), ...(post ? { post } : {}) }));
	const thread = storedThread(post.properties);
	const threads = storedTargetThreads(post.properties);
	const activity = postActivity(post.properties);
	if (post.inReplyTo) addTarget(post.inReplyTo);
	if (post.bookmarkOf) addTarget(post.bookmarkOf);
	for (const key of RESPONSE_PROPERTIES) for (const value of post.properties?.[key] ?? []) addTarget(typeof value === 'object' && value ? (value as { url?: unknown }).url : value);
	return {
		url: new URL(getPostPermalink(post), site).href,
		revision: await publicationRevision(post), targets: [...targets], text,
		title: post.title, published: post.date, sourcePath: post.filePath,
		...(photos.length ? { photos } : {}),
		...(thread ? { thread } : {}),
		...(Object.keys(threads).length ? { threads } : {}),
		...(activity ? { activity } : {}),
		...(post.previousUrls?.length ? { previousUrls: post.previousUrls.map(path => new URL(path, site).href) } : {}),
		// Imported activities may carry historical destination metadata. Never let a
		// polling import or later refresh trigger another automatic send.
		syndicateTo: post.properties?.['pesos-source']?.length ? [] : [...new Set(post.syndicationTargets ?? [])]
	};
}

/** The body of `/publishing.json`: every public post, for the delivery queue to compare against. */
export async function createPublicationManifest(posts: Post[], origin: string): Promise<{ version: 1; publications: Publication[] }> {
	const visible = posts.filter(post => !post.draft && isPublicPost(post) && Number.isFinite(Date.parse(post.date)));
	return { version: 1, publications: await Promise.all(visible.map(post => publicationForPost(post, origin))) };
}
