/**
 * What the editor offers while a draft is written: the site's posts after `[[`, and people the
 * person follows after `@`. A port of the Android core's PostLinks.kt and Mentions.kt, so the same
 * typing finds the same things in every Otso app. No Obsidian imports, so it runs in tests.
 */
export interface Post { url: string; name: string; text: string; tags: string[]; syndication: string[]; draft?: boolean }

export type Service = 'bluesky' | 'mastodon';

/** Someone the person follows: `alice.bsky.social`, or `alice@example.social` on Mastodon. */
export interface Followed { service: Service; handle: string; name: string }

/** Text without case, accents or width, for matching. */
export const fold = (value: string): string => value.normalize('NFKD').replace(/\p{Mn}/gu, '').toLowerCase();

const squeeze = (value: string) => value.trim().replace(/\s+/g, ' ');

/** The post's name, or its first words when it has none. */
export function label(post: Post): string {
	const name = squeeze(post.name);
	if (name) return name;
	const line = squeeze(post.text.trim().split('\n')[0] ?? '');
	const characters = [...line];
	if (characters.length <= 60) return line;
	const cut = characters.slice(0, 60).join('');
	const space = cut.lastIndexOf(' ');
	return (space > 0 ? cut.slice(0, space) : cut).replace(/[,;:. ]+$/, '') + '…';
}

/** A Markdown link whose label and address can't end it early. */
export function markdownLink(name: string, url: string): string {
	return `[${name.replace(/[\\[\]]/g, '\\$&')}](${url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/ /g, '%20')})`;
}

const wordStart = (text: string, term: string): boolean => {
	for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
		if (at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1]!)) return true;
	}
	return false;
};

/** How well a folded name (and text) matches a folded query, 0 best, or null when it doesn't. */
export function rank(name: string, words: string, query: string): number | null {
	if (!query || name.startsWith(query)) return 0;
	const terms = query.split(/\s+/);
	if (terms.every(term => wordStart(name, term))) return 1;
	if (terms.every(term => name.includes(term))) return 2;
	return terms.every(term => wordStart(words, term)) ? 3 : null;
}

export class PostLinks {
	private readonly entries: { post: Post; name: string; words: string }[];

	constructor(posts: Post[]) {
		// Likes, photos without words and the like have no name to type. A draft has no address to link to yet.
		this.entries = posts.filter(post => !post.draft && label(post)).map(post => ({ post, name: fold(label(post)), words: fold(post.text.slice(0, 400)) }));
	}

	/** Posts that match what was typed, best first, and the newest first among equals. */
	matching(name: string, limit = 8): Post[] {
		const query = fold(name.trim());
		return this.entries
			.flatMap(entry => { const at = rank(entry.name, entry.words, query); return at === null ? [] : [{ at, post: entry.post }]; })
			.sort((a, b) => a.at - b.at).slice(0, limit).map(found => found.post);
	}

	/** The only post with exactly this name, in any case. */
	named(name: string): Post | undefined {
		const query = fold(squeeze(name));
		const found = query ? this.entries.filter(entry => entry.name === query) : [];
		return found.length === 1 ? found[0]!.post : undefined;
	}
}

/** The `[[link` being typed at the end of `before`, a line's text up to the caret. `label` follows a `|`. */
export function linkQuery(before: string): { start: number; name: string; label?: string } | null {
	const match = before.match(/(^|[^!])\[\[((?! )[^[\]]{0,200})$/);
	if (!match) return null;
	const typed = match[2]!;
	const bar = typed.indexOf('|');
	const start = before.length - typed.length - 2;
	return bar < 0 ? { start, name: typed } : { start, name: typed.slice(0, bar), label: typed.slice(bar + 1).trim() || undefined };
}

/** The handle being typed at the end of `before`, after an @ that stands on its own: an email address isn't a mention. */
export function mentionQuery(before: string): { start: number; name: string } | null {
	const match = before.match(/(?:^|[\s(—])@([\p{L}\p{N}_.@-]*)$/u);
	return match ? { start: before.length - match[1]!.length - 1, name: match[1]!.toLowerCase() } : null;
}

/** Followed accounts that match: handles that start with it, then names that do, then the rest. */
export function people(query: string, follows: Followed[], limit = 8): Followed[] {
	const at = (one: Followed) => one.handle.toLowerCase().startsWith(query) ? 0 : one.name.toLowerCase().startsWith(query) ? 1 : 2;
	return follows
		.filter(one => one.handle.toLowerCase() !== query && (one.handle.toLowerCase().includes(query) || one.name.toLowerCase().includes(query)))
		.sort((a, b) => at(a) - at(b) || (a.handle.toLowerCase() < b.handle.toLowerCase() ? -1 : 1)).slice(0, limit);
}

/** Tags each once, in the case first seen, most used first. Person tags, which are addresses, are left out. */
export function rankedTags(all: string[]): string[] {
	const seen = new Map<string, { tag: string; count: number }>();
	for (const raw of all) {
		const tag = raw.trim();
		if (!tag || tag.startsWith('http')) continue;
		const known = seen.get(tag.toLowerCase());
		if (known) known.count++; else seen.set(tag.toLowerCase(), { tag, count: 1 });
	}
	return [...seen.entries()].sort(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1)).map(([, { tag }]) => tag);
}

/** Tags to offer for what is typed, without the ones already on the draft. */
export function suggestedTags(input: string, current: string[], known: string[], limit = 24): string[] {
	const query = input.trim().toLowerCase();
	const used = new Set(current.map(tag => tag.toLowerCase()));
	return known.filter(tag => { const key = tag.toLowerCase(); return !used.has(key) && (!query || key.startsWith(query) || key.includes(' ' + query)); }).slice(0, limit);
}

/** Adds what was typed, which may hold several tags with commas between, skipping ones already there. */
export function addTags(current: string[], value: string): string[] {
	const list = [...current];
	for (const part of value.split(',')) {
		const tag = part.trim().replace(/#/g, '');
		if (tag && !list.some(item => item.toLowerCase() === tag.toLowerCase())) list.push(tag);
	}
	return list;
}
