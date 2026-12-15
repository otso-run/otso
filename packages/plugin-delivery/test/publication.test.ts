import { expect, test } from 'bun:test';
import type { Post } from '@otso/plugin-preset-markdown';
import { createPublicationManifest, publicationForPost, publicationRevision } from '../src/index';

const p = (extra: Partial<Post> = {}): Post => ({ slug: 'hello', type: 'note', date: '2026-11-05T23:30:00-05:00', content: 'Hello', filePath: 'notes/hello.md', ...extra });

test('a revision is deterministic, ignores delivery bookkeeping and includes visible edits', async () => {
	const revision = await publicationRevision(p());
	expect(revision).toMatch(/^[a-f0-9]{64}$/);
	expect(await publicationRevision(p({ updated: '2026-11-07', syndication: ['https://social.example/a'], syndicationTargets: ['social'], filePath: 'other' }))).toBe(revision);
	for (const change of [{ content: 'Edited' }, { title: 'Title' }, { photo: [{ url: 'https://media.example/a.jpg' }] }, { draft: true }, { visibility: 'private' }, { category: ['tag'] }, { inReplyTo: 'https://example.com' }, { properties: { 'like-of': ['https://other.example/'] } }]) expect(await publicationRevision(p(change))).not.toBe(revision);
});

test('text and unique external HTTPS links come from sanitized content and relationships', async () => {
	const item = await publicationForPost(p({ contentFormat: 'html', content: '<p>Hello &amp; world</p><script>bad()</script><a href="https://other.example/a#one">A</a><a href="https://other.example/a#two">B</a><a href="http://other.example">HTTP</a><a href="/own">Own</a>', inReplyTo: 'https://reply.example/x', bookmarkOf: 'https://example.com/own', syndicationTargets: ['mastodon', 'bluesky'], properties: { 'like-of': ['https://liked.example/post'] } }), 'https://example.com/');
	expect(item.text).toContain('Hello & world'); expect(item.text).not.toContain('bad()'); expect(item.text).not.toContain('<p>');
	expect(item.targets).toEqual(['https://other.example/a', 'https://reply.example/x', 'https://liked.example/post']);
	expect(item.sourcePath).toBe('notes/hello.md'); expect(item.url).toBe('https://example.com/2026/11/05/hello/'); expect(item.syndicateTo).toEqual(['mastodon', 'bluesky']);
});

test('Markdown links are targets, and a thread and photo placement carry over', async () => {
	const item = await publicationForPost(p({ content: 'See [this](https://other.example/post) and **that**.', photo: [{ url: 'https://media.example/a.jpg', alt: ' A  dog ' }, { url: 'https://media.example/b.jpg' }], properties: { 'syndication-thread': ['One', 'Two'], 'syndication-photo-post': [0, 1] } }), 'https://example.com');
	expect(item.targets).toEqual(['https://other.example/post']); expect(item.text).toBe('See this and that.');
	expect(item.thread).toEqual(['One', 'Two']);
	expect(item.photos).toEqual([{ url: 'https://media.example/a.jpg', alt: 'A dog' }, { url: 'https://media.example/b.jpg', alt: '', post: 1 }]);
});

test('an address written out in a plain-text note is a target, without its trailing punctuation', async () => {
	const item = await publicationForPost(p({ contentFormat: 'text', content: 'Reading https://other.example/post?a=1&b=2. Good <stuff>\n\nAlso (https://second.example/x).' }), 'https://example.com');
	expect(item.targets).toEqual(['https://other.example/post?a=1&b=2', 'https://second.example/x']);
	expect(item.text).toBe('Reading https://other.example/post?a=1&b=2. Good <stuff>\n\nAlso (https://second.example/x).');
});

test('the manifest leaves out private posts, drafts and bad dates, and bounds targets', async () => {
	const posts = [p(), p({ draft: true }), p({ deleted: true }), p({ visibility: 'private' }), p({ postStatus: 'draft' }), p({ date: 'bad' })];
	expect((await createPublicationManifest(posts, 'https://example.com')).publications).toHaveLength(1);
	const many = await publicationForPost(p({ contentFormat: 'html', content: Array.from({ length: 40 }, (_, i) => `<a href="https://other.example/${i}">${i}</a>`).join('') }), 'https://example.com');
	expect(many.targets).toHaveLength(32);
});

test('text written for one network, and a single written post, carry over', async () => {
	const item = await publicationForPost(p({ properties: { 'syndication-thread': ['Shared {link}'], 'syndication-thread-bluesky': ['Short one', 'Short two'], 'syndication-thread-mastodon': [''] } }), 'https://example.com');
	expect(item.thread).toEqual(['Shared {link}']);
	expect(item.threads).toEqual({ bluesky: ['Short one', 'Short two'] });
	expect((await publicationForPost(p(), 'https://example.com')).threads).toBeUndefined();
});

test('a like or repost carries its address, and other posts carry none', async () => {
	expect((await publicationForPost(p({ properties: { 'repost-of': ['https://social.example.org/@a/1'] } }), 'https://example.com/')).activity).toEqual({ kind: 'repost', url: 'https://social.example.org/@a/1' });
	expect((await publicationForPost(p({ properties: { 'like-of': [{ type: ['h-cite'], properties: {}, url: 'https://social.example.org/@a/2' }] } } as any), 'https://example.com/')).activity).toEqual({ kind: 'like', url: 'https://social.example.org/@a/2' });
	expect((await publicationForPost(p({ properties: { 'like-of': ['javascript:alert(1)'] } }), 'https://example.com/')).activity).toBeUndefined();
	expect((await publicationForPost(p(), 'https://example.com/')).activity).toBeUndefined();
});
