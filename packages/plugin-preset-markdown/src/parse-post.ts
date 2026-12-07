/** A post file read into the fields a site's pages and the delivery queue use. */
import { parse } from 'yaml';
import { PLURAL_TO_SINGULAR } from './paths';

export interface MediaItem { url: string; alt?: string; type?: string }

export interface Post {
	slug: string;
	/** The post type, from the file's folder: note, article, photo and so on. */
	type: string;
	/** `published`, with the local time zone offset it was written with. */
	date: string;
	updated?: string;
	/** Networks the post asks to be sent to. */
	syndicationTargets?: string[];
	title?: string;
	bookmarkOf?: string;
	inReplyTo?: string;
	summary?: string;
	category?: string | string[];
	content: string;
	contentFormat?: 'text' | 'html' | 'markdown';
	postStatus?: string;
	deleted?: boolean;
	visibility?: string;
	draft?: boolean;
	/** Links to the post's copies on other networks. */
	syndication?: string[];
	photo?: MediaItem[];
	video?: MediaItem[];
	audio?: MediaItem[];
	microformatType?: string;
	channel?: string;
	/** Every front matter value that is not reserved, as Micropub properties. */
	properties?: Record<string, unknown[]>;
	/** Paths the post had before its slug changed, such as /2026/11/14/old-slug/. They redirect here. */
	previousUrls?: string[];
	filePath: string;
}

function normalizeMedia(value: unknown, altFallbacks?: unknown): MediaItem[] | undefined {
	if (!value) return undefined;
	const items = Array.isArray(value) ? value : [value];
	const altList = Array.isArray(altFallbacks) ? altFallbacks : [];
	const normalized = items.map((item, i): MediaItem | null => {
		if (typeof item === 'string') return { url: item, alt: typeof altList[i] === 'string' ? altList[i] : undefined };
		if (item && typeof item === 'object' && (typeof (item as Record<string, unknown>).url === 'string' || typeof (item as Record<string, unknown>).value === 'string')) {
			const m = item as Record<string, unknown>;
			return { url: (m.url ?? m.value) as string, alt: typeof m.alt === 'string' ? m.alt : typeof altList[i] === 'string' ? (altList[i] as string) : undefined, type: typeof m.type === 'string' ? m.type : undefined };
		}
		return null;
	}).filter((m): m is MediaItem => m !== null);
	return normalized.length > 0 ? normalized : undefined;
}

export function parsePost(fileContent: string, type: string, file: string): Post {
	const frontmatter = fileContent.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	const data = frontmatter ? (parse(frontmatter[1]) ?? {}) : {};
	const content = frontmatter ? fileContent.slice(frontmatter[0].length) : fileContent;
	// Remove .md and the date prefix (YYYY-MM-DD-) to get the slug.
	const slug = file.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
	// YAML's core schema keeps ISO timestamps as strings, including their local time zone.
	const dateStr = typeof data.date === 'string' ? data.date : '';
	const first = (value: unknown) => Array.isArray(value) ? value[0] : value;
	return {
		slug,
		type: PLURAL_TO_SINGULAR[type],
		date: dateStr,
		updated: typeof first(data.updated) === 'string' ? first(data.updated) : undefined,
		syndicationTargets: data.syndicationTargets === undefined ? undefined : [...new Set((Array.isArray(data.syndicationTargets) ? data.syndicationTargets : [data.syndicationTargets]).filter((value: unknown): value is string => typeof value === 'string' && value.length > 0))] as string[],
		title: data.title,
		bookmarkOf: data.bookmarkOf,
		inReplyTo: data.inReplyTo,
		summary: data.summary,
		category: data.category,
		content,
		contentFormat: data._micropubContentFormat ?? 'markdown',
		postStatus: data['post-status'] === undefined ? undefined : String(first(data['post-status'])),
		deleted: data.deleted === undefined ? false : ![false, 'false'].includes(first(data.deleted) as boolean | string),
		visibility: data.visibility === undefined ? undefined : String(first(data.visibility)),
		draft: data.draft === true,
		syndication: data.syndication,
		photo: normalizeMedia(data.photo, data['mp-photo-alt']),
		video: normalizeMedia(data.video),
		audio: normalizeMedia(data.audio),
		microformatType: data._micropubType ?? ({ events: 'h-event', reviews: 'h-review', recipes: 'h-recipe', venues: 'h-card' } as Record<string, string>)[type] ?? 'h-entry',
		channel: data._micropubChannel,
		...(Array.isArray(data._micropubPreviousUrls) && data._micropubPreviousUrls.length ? { previousUrls: data._micropubPreviousUrls.filter((value: unknown): value is string => typeof value === 'string' && value.startsWith('/')) } : {}),
		properties: Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('_')).map(([key, value]) => [key, Array.isArray(value) ? value : [value]])),
		filePath: `${type}/${file}`
	};
}

export function isPublicPost(post: Post): boolean {
	return !post.draft && !post.deleted && (post.postStatus === undefined || post.postStatus === 'published') &&
		(post.visibility === undefined || post.visibility === 'public');
}
