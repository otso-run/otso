import { describe, expect, test } from 'bun:test';
import { addTags, label, linkQuery, markdownLink, mentionQuery, people, PostLinks, rankedTags, suggestedTags, type Followed, type Post } from '../src/links';
import { publishableMarkdown, type Account, type Http, type HttpResponse } from '../src/micropub';
import { accountOf, emptySite, postFrom, refreshSite, siteTags } from '../src/site';

const post = (slug: string, name = '', text = '', more: Partial<Post> = {}): Post => ({ url: `https://example.com/${slug}`, name, text, tags: [], syndication: [], ...more });
const links = new PostLinks([
	post('bread-2', 'More about bread'), post('bread', 'Bread and butter'), post('cafe', 'Café notes'),
	post('walk', '', 'Walked along the canal with a loaf of bread'), post('wip', 'Bread draft', '', { draft: true }), post('photo')
]);
const slugs = (posts: Post[]) => posts.map(item => item.url.split('/').pop());

describe('links to posts', () => {
	test('names that start with what was typed come first', () => {
		expect(slugs(links.matching('bread'))).toEqual(['bread', 'bread-2', 'walk']);
		expect(slugs(links.matching('cafe'))).toEqual(['cafe']);
		expect(links.matching('')).toHaveLength(4);
		expect(links.matching('nothing like it')).toEqual([]);
	});

	test('finds the link being typed', () => {
		expect(linkQuery('See [[bre')).toEqual({ start: 4, name: 'bre' });
		expect(linkQuery('[[')).toEqual({ start: 0, name: '' });
		expect(linkQuery('[[bread|this')).toEqual({ start: 0, name: 'bread', label: 'this' });
		for (const text of ['[bre', '[[bread]] and', '![[bre', 'if [[ -f']) expect(linkQuery(text)).toBeNull();
	});

	test('a post is named by its exact name, unless two share it', () => {
		expect(links.named('café NOTES')?.url).toBe('https://example.com/cafe');
		expect(links.named('bread')).toBeUndefined();
		expect(new PostLinks([post('a', 'Same'), post('b', 'Same')]).named('Same')).toBeUndefined();
	});

	test('labels and addresses can’t end a link early', () => {
		expect(markdownLink('a [b]', 'https://example.com/x_(y)')).toBe('[a \\[b\\]](https://example.com/x_%28y%29)');
		expect(label(post('a', '', 'Short  one\nsecond line'))).toBe('Short one');
		expect(label(post('a', '', 'word '.repeat(40)))).toEndWith('word…');
	});

	test('a wiki link to a post publishes as a link to it', () => {
		const find = (target: string) => links.named(target)?.url;
		expect(publishableMarkdown('See [[Café notes]], [[Café notes|this]] and [[My own note]].', [], true, find))
			.toBe('See [Café notes](https://example.com/cafe), [this](https://example.com/cafe) and My own note.');
	});
});

describe('mentions and tags', () => {
	const follows: Followed[] = [
		{ service: 'bluesky', handle: 'zed.example', name: 'Alice Zed' }, { service: 'bluesky', handle: 'alice.example', name: 'Alice' },
		{ service: 'mastodon', handle: 'ali@social.example', name: 'Ali' }
	];

	test('finds the handle being typed, but not an email address', () => {
		expect(mentionQuery('Thanks @Ali')).toEqual({ start: 7, name: 'ali' });
		expect(mentionQuery('cc (@alice@exa')).toEqual({ start: 4, name: 'alice@exa' });
		expect(mentionQuery('mail me@example.com')).toBeNull();
		expect(mentionQuery('@alice hi')).toBeNull();
	});

	test('people whose handle starts with it come first', () => {
		expect(people('ali', follows).map(one => one.handle)).toEqual(['ali@social.example', 'alice.example', 'zed.example']);
		expect(people('alice.example', follows)).toEqual([]);
	});

	test('tags are suggested most used first and added once', () => {
		const known = rankedTags(['web', 'Food', 'web', 'food', 'web', 'https://p.example/', 'art']);
		expect(known).toEqual(['web', 'Food', 'art']);
		expect(suggestedTags('f', [], known)).toEqual(['Food']);
		expect(suggestedTags('', ['WEB'], known)).toEqual(['Food', 'art']);
		expect(addTags(['web'], '#art, Web,')).toEqual(['web', 'art']);
	});
});

describe('reading the site', () => {
	const account: Account = { me: 'https://example.com/', micropub: 'https://example.com/micropub', scope: 'create', token: 't' };
	const item = (n: number, more: Record<string, unknown> = {}) => ({ type: ['h-entry'], properties: { url: [`https://example.com/${n}`], name: [`Post ${n}`], category: ['web'], ...more } });
	const now = 2_000_000_000_000;
	function site(pages: Record<string, unknown[]>, down = false) {
		const asked: string[] = [];
		const http: Http = async (request): Promise<HttpResponse> => {
			const url = new URL(request.url);
			const json = (value: unknown, headers: Record<string, string> = {}): HttpResponse => ({ status: 200, headers, text: JSON.stringify(value) });
			if (url.host === 'example.com') {
				expect(request.headers.Authorization).toBe('Bearer t');
				const q = url.searchParams.get('q'), after = url.searchParams.get('after') ?? '';
				asked.push(q + after);
				if (q === 'config') return json({ 'syndicate-to': [{ uid: 'b', name: 'Bluesky', user: { url: 'https://bsky.app/profile/me.example' } }] });
				if (down) return { status: 500, headers: {}, text: '' };
				return pages[after] ? json({ items: pages[after], paging: pages[after + 'x'] ? { after: after + 'x' } : {} }) : { status: 400, headers: {}, text: '{}' };
			}
			// The token goes to the person's own site only.
			expect(request.headers.Authorization).toBeUndefined();
			if (url.host === 'public.api.bsky.app') return json(url.searchParams.get('cursor') ? { follows: [{ handle: 'b.example', displayName: '' }] } : { follows: [{ handle: 'a.example', displayName: 'A' }], cursor: 'c' });
			if (url.pathname.endsWith('/lookup')) return json({ id: '42' });
			if (url.searchParams.get('max_id')) return json([{ acct: 'far@other.example', display_name: 'Far' }]);
			return json([{ acct: 'near', display_name: 'Near' }], { link: '<https://social.example/api/v1/accounts/42/following?max_id=7>; rel="next", <https://social.example/p>; rel="prev"' });
		};
		return { http, asked };
	}

	test('reads every post, then only new ones, and follows from both networks', async () => {
		const first = site({ '': [item(3), item(2, { syndication: ['https://social.example/@me/1'] })], x: [item(1)] });
		const data = await refreshSite(emptySite(''), account, first.http, now);
		expect(data.posts.map(one => one.name)).toEqual(['Post 3', 'Post 2', 'Post 1']);
		expect(siteTags(data)).toEqual(['web']);
		expect(data.follows.map(one => one.handle)).toEqual(['a.example', 'b.example', 'near@social.example', 'far@other.example']);
		const again = site({ '': [item(4), item(3)], x: [item(1)] });
		expect(await refreshSite(data, account, again.http, now + 60_000)).toEqual(data);
		expect(again.asked).toEqual([]);
		const later = await refreshSite(data, account, again.http, now + 2 * 3_600_000);
		expect(again.asked).toEqual(['source']);
		expect(later.posts.map(one => one.name)).toEqual(['Post 4', 'Post 3', 'Post 2', 'Post 1']);
	});

	test('what can’t be read keeps what was there, and another account starts over', async () => {
		const data = { ...emptySite(account.me), posts: [post('a', 'A')] };
		const kept = await refreshSite(data, account, site({}, true).http, now);
		expect(kept.posts).toEqual(data.posts);
		expect(kept.checked).toBe(0);
		expect((await refreshSite({ ...data, me: 'https://other.example/' }, account, site({}).http, now)).posts).toEqual([]);
	});

	test('reads posts and accounts', () => {
		expect(postFrom({ properties: { url: ['https://example.com/1'], content: [{ html: '<p>Bread &amp; butter</p><p>x</p>' }], 'post-status': ['draft'] } }))
			.toEqual({ url: 'https://example.com/1', name: '', text: 'Bread & butter\nx', tags: [], syndication: [], draft: true });
		expect(postFrom({ properties: {} })).toBeNull();
		expect(accountOf('https://mastodon.example/@me/12')).toEqual({ service: 'mastodon', handle: 'me', instance: 'https://mastodon.example' });
		expect(accountOf('https://example.com/2026/post')).toBeNull();
	});
});
