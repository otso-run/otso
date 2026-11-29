import { expect, test } from 'bun:test';
import { readDocument } from '@otso/plugin-preset-markdown';
import { activityDocument, alreadyRepresented, blueskyActivity, blueskyPage, duplicateOriginal, identity, importedContent, indexIdentities, mastodonActivity, mastodonPage, type Activity } from '../src/index';

const did = 'did:plc:abcdef';
const url = `https://bsky.app/profile/${did}/post/abc123`;
const activity: Activity = { id: `at://${did}/app.bsky.feed.like/xyz`, service: 'bluesky', kind: 'like', url, target: url, published: '2026-11-07T01:00:00Z', properties: {} };
const mastodon = { account: { locked: false }, id: '123', url: 'https://social.example.org/@owner/123', created_at: '2026-11-07T01:00:00Z', visibility: 'public', content: '<p>Hello<script>alert(1)</script></p>', media_attachments: [{ type: 'image', url: 'https://social.example.org/image.jpg', description: 'An image' }] };

test('what the site already has is recognized by any of its addresses, and each action stays its own', () => {
	const actors = { 'example.com': did };
	const keys = indexIdentities([{ properties: { 'like-of': ['https://bsky.app/profile/example.com/post/abc123/'] } }], actors);
	expect(alreadyRepresented(activity, keys, actors)).toBe(true);
	expect(alreadyRepresented({ ...activity, kind: 'repost' }, keys, actors)).toBe(false);
	expect(alreadyRepresented({ ...activity, kind: 'post' }, keys, actors)).toBe(false);
	const postKeys = indexIdentities([{ properties: { syndication: [url] } }]);
	expect(alreadyRepresented({ ...activity, kind: 'post' }, postKeys)).toBe(true);
	expect(alreadyRepresented(activity, postKeys)).toBe(true);
	expect(alreadyRepresented({ ...activity, kind: 'repost' }, postKeys)).toBe(true);
	expect(identity('like', 'https://social.example.org/users/owner/statuses/123?x=y')).toBe(identity('like', mastodon.url));
	expect(identity('like', `at://${did}/app.bsky.feed.post/abc123`)).toBe(identity('like', url));
});

test('liking your own post, at its permalink or any copy, makes no new entry', () => {
	const permalink = 'https://example.com/2025/09/07/a-post/';
	const canonical = 'https://social.example.org/@owner/115164254382519869';
	const alias = 'https://other.example/@owner@social.example.org/456';
	const actors = { [alias]: canonical };
	const keys = indexIdentities([{ permalink, properties: { syndication: [canonical] } }], actors);
	for (const target of [permalink.slice(0, -1), canonical, alias]) expect(alreadyRepresented({ ...activity, target }, keys, actors)).toBe(true);
	expect(alreadyRepresented(activity, keys, actors)).toBe(false);
});

test('a merged post answers for every network it was found on, and a deleted import stays imported', () => {
	const keys = indexIdentities([{ properties: { syndication: [url, mastodon.url], 'pesos-source': ['mastodon:post:123', `at://${did}/app.bsky.feed.post/abc123`] } }]);
	expect(alreadyRepresented({ ...activity, kind: 'post' }, keys)).toBe(true);
	expect(alreadyRepresented({ ...activity, kind: 'post', id: 'mastodon:post:123', url: mastodon.url, target: undefined }, keys)).toBe(true);
	expect(alreadyRepresented({ ...activity, target: mastodon.url }, keys)).toBe(true);
	expect(alreadyRepresented(activity, indexIdentities([{ properties: { 'pesos-source': [activity.id], deleted: ['true'] } }]))).toBe(true);
	const caption = indexIdentities([{ properties: { 'like-of': ['https://example.org/original'], syndication: [mastodon.url] } }]);
	expect(alreadyRepresented(mastodonActivity(mastodon, 'post', 'now')!, caption)).toBe(true);
});

test('imported files carry local dates and stable names, and never ask to be sent out again', async () => {
	const first = await activityDocument(activity, 'America/New_York');
	expect(first.path).toBe('likes/2026-11-06-abc123.md');
	expect(await activityDocument(activity, 'America/New_York')).toEqual(first);
	const p = readDocument(first.content).properties;
	expect(p.published).toEqual(['2026-11-06T20:00:00-05:00']);
	expect(p['like-of']).toEqual([url]);
	expect(p['mp-syndicate-to']).toBeUndefined();
	expect(p.syndication).toBeUndefined();
	expect(p['pesos-source']).toEqual([activity.id]);
	const like = { ...activity, service: 'mastodon' as const, url: mastodon.url, target: mastodon.url };
	expect((await activityDocument(like, 'America/New_York')).path).toBe('likes/2026-11-06-123.md');
	expect((await activityDocument({ ...like, kind: 'repost' }, 'America/New_York', ['likes/2026-11-06-123.md'])).path).toBe('reposts/2026-11-06-123-repost.md');
	expect((await activityDocument(activity, 'America/New_York', ['notes/2026-11-06-abc123.md'])).path).toBe('likes/2026-11-06-abc123-like.md');
});

test('Mastodon: only public posts, cleaned markup, photos with their descriptions', () => {
	const post = mastodonActivity(mastodon, 'post', '2026-11-07T00:00:00Z')!;
	expect(JSON.stringify(post.properties.content)).not.toContain('<script>');
	expect(post.properties.photo).toEqual([{ url: 'https://social.example.org/image.jpg', alt: 'An image' }]);
	expect(mastodonActivity({ ...mastodon, visibility: 'private' }, 'post', 'now')).toBeUndefined();
	expect(mastodonActivity({ ...mastodon, reblog: { ...mastodon, visibility: 'unlisted' } }, 'post', 'now')).toBeUndefined();
	const boost = mastodonActivity({ ...mastodon, id: '456', reblog: mastodon }, 'post', 'now')!;
	expect(boost.kind).toBe('repost');
	expect(boost.target).toBe(mastodon.url);
	expect(mastodonActivity(mastodon, 'like', '2026-11-08T00:00:00Z')!.published).toBe(mastodon.created_at);
});

test('Mastodon: a like or boost is kept only of a public post by an account that is not locked', () => {
	for (const kind of ['like', 'post'] as const) for (const visibility of ['public', 'unlisted', 'private', 'direct', undefined]) for (const locked of [true, false, undefined]) {
		const original = { ...mastodon, visibility, account: locked === undefined ? undefined : { locked } };
		const status = kind === 'post' ? { ...mastodon, id: 'boost', reblog: original } : original;
		expect(!!mastodonActivity(status, kind, activity.published)).toBe(visibility === 'public' && locked === false);
	}
});

test('Bluesky: posts, likes and reposts are separate records, with links, replies and photos kept', () => {
	const record = { uri: `at://${did}/app.bsky.feed.post/abc123`, value: { createdAt: activity.published, text: 'a link', facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/full-link' }] }], reply: { parent: { uri: `at://${did}/app.bsky.feed.post/parent` } }, embed: { $type: 'app.bsky.embed.images', images: [{ alt: 'Alt', image: { ref: { $link: 'cid' } } }] } } };
	const post = blueskyActivity(record, 'post')!;
	expect(post.properties.content).toEqual(['a link\n\nhttps://example.com/full-link']);
	expect(post.properties['p3k-content-type']).toEqual(['text/markdown']);
	expect(post.properties['in-reply-to']).toEqual([`https://bsky.app/profile/${did}/post/parent`]);
	expect(post.properties.photo?.[0]).toMatchObject({ alt: 'Alt' });
	expect(blueskyActivity({ uri: activity.id, value: { createdAt: activity.published, subject: { uri: record.uri } } }, 'like')!.target).toBe(url);
});

test('Bluesky: a shortened link points at the full address, and a link card is kept as a card', () => {
	const text = 'worth reading example.net/2026/11/13/a-lo...';
	const start = new TextEncoder().encode('worth reading ').length;
	const record = { uri: `at://${did}/app.bsky.feed.post/abc123`, value: {
		createdAt: activity.published, text,
		facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.net/2026/11/13/a-long-title/' }], index: { byteStart: start, byteEnd: new TextEncoder().encode(text).length } }],
		embed: { $type: 'app.bsky.embed.external', external: { uri: 'https://example.net/2026/11/13/a-long-title/', title: 'A long title', description: 'About it.', thumb: { ref: { $link: 'bafkreiexamplecid' } } } }
	} };
	const post = blueskyActivity(record, 'post')!;
	expect(post.properties.content).toEqual(['worth reading [example.net/2026/11/13/a-lo...](https://example.net/2026/11/13/a-long-title/)']);
	expect(post.properties._micropubLinkPreviews).toEqual([{ url: 'https://example.net/2026/11/13/a-long-title/', title: 'A long title', description: 'About it.', image: `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/bafkreiexamplecid@jpeg` }]);
	const plain = blueskyActivity({ uri: record.uri, value: { createdAt: activity.published, text: 'Read this\n\ntwice', embed: { $type: 'app.bsky.embed.external', external: { uri: 'https://example.com/a', title: 'A', description: '' } } } }, 'post')!;
	expect(plain.properties.content).toEqual(['Read this\n\ntwice']);
	expect(plain.properties._micropubLinkPreviews).toEqual([{ url: 'https://example.com/a', title: 'A', description: '' }]);
});

test('paging keeps the ids of posts it left out, so they are not read again', async () => {
	const get = async () => ({ data: [{ ...mastodon, visibility: 'private' }], link: '<https://social.example.org/api/v1/favourites?max_id=999>; rel="next"' });
	const page = await mastodonPage(get, 'https://social.example.org', 'token', '1', 'like');
	expect(page.activities).toEqual([]);
	expect(page.ids).toEqual(['mastodon:like:123']);
	expect(page.cursor).toBe('999');
	let requested = '';
	await blueskyPage(async u => { requested = u; return { data: { records: [], cursor: 'opaque' } }; }, 'https://bsky.social', did, 'repost', 'before');
	expect(requested).toContain('collection=app.bsky.feed.repost');
	expect(requested).toContain('cursor=before');
});

test('imported posts are stored as Markdown unless Markdown would show them differently', () => {
	const post = mastodonActivity({ id: '1', url: 'https://social.example.org/@owner/1', created_at: '2026-01-01T00:00:00Z', visibility: 'public', account: { locked: false },
		content: '<p>Hi <span class="h-card"><a href="https://mas.example/@a" class="u-url mention">@<span>a</span></a></span> *really*<br>see <a href="https://example.com/x_y"><span class="invisible">https://</span><span>example.com/x_y</span></a></p>' }, 'post', '2026-01-02T00:00:00Z', { breaks: true })!;
	expect(post.properties.content).toEqual(['Hi [@a](https://mas.example/@a) \\*really\\*\nsee https://example.com/x_y']);
	expect(post.properties['p3k-content-type']).toEqual(['text/markdown']);
	// Where a line break in Markdown is not shown, a post with line breaks stays HTML.
	expect(mastodonActivity({ ...mastodon, content: '<p>one<br>two</p>' }, 'post', 'now')!.properties.content![0]).toHaveProperty('html');
	expect(importedContent('<p>one</p><p>two</p>').content).toEqual(['one\n\ntwo']);
	expect(importedContent('<table><tr><td>a</td></tr></table>').content![0]).toHaveProperty('html');
});

const text = 'to play in a place where there is resonance';
const copy: Activity = { id: 'mastodon:post:123', kind: 'post', service: 'mastodon', url: 'https://social.example.org/@owner/123', published: '2025-08-05T00:01:00Z', properties: { content: [{ html: `<p>${text}</p>` }] } };
const original = { properties: { content: [text], published: ['2025-08-04T23:59:00Z'], 'pesos-source': [`at://${did}/app.bsky.feed.post/abc`], syndication: [`https://bsky.app/profile/${did}/post/abc`] } };

test('the same words on two networks are one post, across formats and midnight', () => {
	expect(duplicateOriginal(copy, [original])).toBe(original);
	expect(duplicateOriginal({ ...copy, properties: { content: [{ html: `<p> ${text.replaceAll(' ', '  ')} </p>` }] } }, [original])).toBe(original);
});

test('nothing is merged on weak evidence', () => {
	expect(duplicateOriginal({ ...copy, kind: 'like' }, [original])).toBeUndefined();
	expect(duplicateOriginal({ ...copy, properties: { content: ['hello'] } }, [original])).toBeUndefined();
	expect(duplicateOriginal(copy, [original, { ...original }])).toBeUndefined();
	expect(duplicateOriginal({ ...copy, published: '2025-08-07T00:00:00Z' }, [original])).toBeUndefined();
	expect(duplicateOriginal(copy, [{ properties: { ...original.properties, 'pesos-source': ['mastodon:post:456'] } }])).toBeUndefined();
	expect(duplicateOriginal(copy, [{ properties: { ...original.properties, deleted: ['true'] } }])).toBeUndefined();
	for (const key of ['photo', 'video', 'audio', 'in-reply-to', 'like-of', 'repost-of']) expect(duplicateOriginal(copy, [{ properties: { ...original.properties, [key]: ['https://example.com/item'] } }])).toBeUndefined();
	expect(duplicateOriginal({ ...copy, properties: { ...copy.properties, photo: [{ url: 'https://example.com/image' }] } }, [original])).toBeUndefined();
	expect(duplicateOriginal({ ...copy, properties: { ...copy.properties, summary: ['CW'] } }, [original])).toBeUndefined();
});

test('links are compared by where they go, not how a network shortened them', () => {
	const content = `${text} https://example.com/article`;
	const entry = { properties: { ...original.properties, content: [content] } };
	expect(duplicateOriginal({ ...copy, properties: { content: [{ html: `<p>${text} <a href="https://example.com/article">https://example.com/art…</a></p>` }] } }, [entry])).toBe(entry);
	expect(duplicateOriginal({ ...copy, properties: { content: [{ html: `<p>${text} <a href="https://different.example/article">https://example.com/art…</a></p>` }] } }, [entry])).toBeUndefined();
});
