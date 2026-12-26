/**
 * What the site and its networks know that helps with writing: the posts to link to, their tags,
 * and the people followed on Bluesky and Mastodon. Kept in one file in the plugin's folder, so it
 * works offline, and read again when it gets old. No Obsidian imports, so it runs in tests.
 */
import { rankedTags, type Followed, type Post, type Service } from './links';
import type { Account, Http } from './micropub';

export interface SiteData {
	me: string;
	posts: Post[];
	/** Tags the site lists itself, for a site that doesn't list its posts. */
	tags: string[];
	follows: Followed[];
	/** When all posts were read, when new ones were last looked for, and when each network was read. */
	full: number;
	checked: number;
	networks: Partial<Record<Service, number>>;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Every post is read again this often, for names and tags that changed. */
const FULL = 7 * DAY;
const MAX_PAGES = 200;

export const emptySite = (me: string): SiteData => ({ me, posts: [], tags: [], follows: [], full: 0, checked: 0, networks: {} });

/** The tags to suggest, most used first. */
export const siteTags = (data: SiteData): string[] => rankedTags([...data.posts.flatMap(post => post.tags), ...data.tags]);

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
const string = (value: unknown): string => typeof value === 'string' ? value : '';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ' };
const plain = (html: string) => html.replace(/<(br|\/p|\/h\d|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
	.replace(/&(?:#(\d+)|(\w+));/g, (all, code?: string, name?: string) => code ? String.fromCodePoint(Math.min(Number(code), 0x10ffff)) : ENTITIES[name!] ?? all).trim();

/** A post from the site's `q=source` list. */
export function postFrom(item: unknown): Post | null {
	const properties = record(record(item).properties);
	const url = string(array(properties.url)[0]);
	if (!/^https?:\/\//.test(url)) return null;
	const content = array(properties.content)[0];
	const text = typeof content === 'string' ? content : string(record(content).text) || string(record(content).value) || plain(string(record(content).html));
	return {
		url, name: string(array(properties.name)[0]), text: text.slice(0, 400),
		tags: array(properties.category).map(string).filter(Boolean),
		syndication: array(properties.syndication).map(value => string(value) || string(record(value).value)).filter(Boolean),
		...(string(array(properties['post-status'])[0]) === 'draft' ? { draft: true } : {})
	};
}

/** The account a profile or post link belongs to. */
export function accountOf(link: string): { service: Service; handle: string; instance: string } | null {
	let url: URL;
	try { url = new URL(link); } catch { return null; }
	const [first = '', second = ''] = url.pathname.split('/').filter(Boolean);
	if (url.host === 'bsky.app') return first === 'profile' && second ? { service: 'bluesky', handle: second, instance: '' } : null;
	const instance = `https://${url.host}`;
	if (/^@[^@]+$/.test(first)) return { service: 'mastodon', handle: first.slice(1), instance };
	return first === 'users' && second ? { service: 'mastodon', handle: second, instance } : null;
}

/** The account most of the site's copies on a network belong to. */
function ownAccount(service: Service, links: string[]) {
	const counts = new Map<string, number>();
	for (const link of links) {
		const account = accountOf(link);
		if (account?.service === service) { const key = JSON.stringify(account); counts.set(key, (counts.get(key) ?? 0) + 1); }
	}
	const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
	return best ? JSON.parse(best[0]) as NonNullable<ReturnType<typeof accountOf>> : null;
}

/** Reads who the person follows, from the network's public API. */
export async function fetchFollows(account: NonNullable<ReturnType<typeof accountOf>>, http: Http): Promise<Followed[]> {
	const get = async (url: string) => {
		const response = await http({ url, method: 'GET', headers: { Accept: 'application/json' } });
		if (response.status !== 200) throw new Error(`${new URL(url).host} answered ${response.status}`);
		return { value: JSON.parse(response.text) as unknown, link: Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'link')?.[1] ?? '' };
	};
	const found: Followed[] = [];
	if (account.service === 'bluesky') {
		let cursor = '';
		for (let page = 0; page < 50; page++) {
			const { value } = await get(`https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?limit=100&actor=${encodeURIComponent(account.handle)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
			for (const item of array(record(value).follows).map(record)) {
				const handle = string(item.handle);
				if (handle && handle !== 'handle.invalid') found.push({ service: 'bluesky', handle, name: string(item.displayName).trim() || handle });
			}
			const next = string(record(value).cursor);
			if (!next || next === cursor) break;
			cursor = next;
		}
		return found;
	}
	const host = new URL(account.instance).host;
	const id = string(record((await get(`${account.instance}/api/v1/accounts/lookup?acct=${encodeURIComponent(account.handle)}`)).value).id);
	let next: string | undefined = id ? `${account.instance}/api/v1/accounts/${encodeURIComponent(id)}/following?limit=80` : undefined;
	// Only the instance itself is followed to the next page.
	for (let page = 0; next && page < 50 && next.startsWith(`https://${host}/`); page++) {
		const { value, link } = await get(next);
		for (const item of array(value).map(record)) {
			const acct = string(item.acct);
			if (acct) found.push({ service: 'mastodon', handle: acct.includes('@') ? acct : `${acct}@${host}`, name: string(item.display_name).trim() || acct });
		}
		next = link.match(/<([^>]*)>[^<]*?rel="?next"?/)?.[1];
	}
	return found;
}

/**
 * `data` with what is old read again: new posts every hour, every post weekly, and each network
 * daily. Whatever can't be read keeps what was there and is tried again the next time.
 */
export async function refreshSite(data: SiteData, account: Account, http: Http, now = Date.now(), log: (error: unknown) => void = () => {}): Promise<SiteData> {
	const next: SiteData = { ...(data.me === account.me ? data : emptySite(account.me)) };
	next.networks = { ...next.networks };
	const headers = { Authorization: `Bearer ${account.token}`, Accept: 'application/json' };
	const query = (parameters: Record<string, string>) =>
		http({ url: account.micropub + (account.micropub.includes('?') ? '&' : '?') + new URLSearchParams(parameters).toString(), method: 'GET', headers });

	if (now - next.checked > HOUR) {
		try {
			const full = now - next.full > FULL;
			const known = new Set(full ? [] : next.posts.map(post => post.url));
			const read: Post[] = [];
			let after = '', listed = true, reached = false;
			for (let page = 0; page < MAX_PAGES && !reached; page++) {
				const response = await query({ q: 'source', limit: '100', ...(after ? { after } : {}) });
				if (response.status !== 200) {
					if (page > 0 || ![400, 401, 403, 404, 405, 501].includes(response.status)) throw new Error(`Your site answered ${response.status} (listing posts)`);
					listed = false;
					break;
				}
				const value = record(JSON.parse(response.text));
				if (!Array.isArray(value.items)) { listed = false; break; }
				const posts = value.items.map(postFrom).filter((post): post is Post => post !== null);
				read.push(...posts);
				const more = string(record(value.paging).after);
				// Posts come newest first, so a page that ends in one already here has every new one.
				reached = !more || more === after || !posts.length || known.has(posts.at(-1)!.url);
				after = more;
			}
			if (listed) {
				const urls = new Set(read.map(post => post.url));
				next.posts = [...new Map(read.map(post => [post.url, post])).values(), ...(full ? [] : next.posts.filter(post => !urls.has(post.url)))];
				if (full) next.full = now;
			} else {
				const response = await query({ q: 'category' });
				if (response.status === 200) next.tags = array(record(JSON.parse(response.text)).categories).map(value => string(value) || string(record(value).name)).filter(Boolean);
			}
			next.checked = now;
		} catch (error) { log(error); }
	}

	const due = (['bluesky', 'mastodon'] as const).filter(service => now - (next.networks[service] ?? 0) > DAY);
	if (due.length) {
		let named: string[] = [];
		try {
			const response = await query({ q: 'config' });
			if (response.status === 200) named = array(record(JSON.parse(response.text))['syndicate-to']).map(target => string(record(record(target).user).url)).filter(Boolean);
		} catch (error) { log(error); }
		for (const service of due) {
			const own = ownAccount(service, named) ?? ownAccount(service, next.posts.flatMap(post => post.syndication));
			if (!own) continue;
			try {
				next.follows = [...next.follows.filter(one => one.service !== service), ...await fetchFollows(own, http)];
				next.networks[service] = now;
			} catch (error) { log(error); }
		}
	}
	return next;
}
