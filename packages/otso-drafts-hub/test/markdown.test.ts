import { describe, expect, test } from 'bun:test';
import { draftPath, slug, toMarkdown } from '../src/markdown';

describe('draft Markdown', () => {
	test('writes front matter the way the apps do', () => {
		const markdown = toMarkdown({
			id: '1A2B3C4D-0000-4000-8000-000000000000', type: 'article', title: 'Trip "notes"',
			body: '\nHello\n\nworld\n\n',
			meta: {
				tags: ['travel', ' rail '], slug: '', 'syndicate-to': ['https://social.example.org/'], 'post-status': 'draft',
				fields: { rating: '5', empty: '' },
				legs: [{ 'transit-type': 'train', origin: 'A', destination: '' }],
				attachments: [{ file: 'media/1a2b3c4d-aaaaaaaa.jpg', type: 'image/jpeg', alt: 'A view' }],
				site: 'https://example.com/', extra: { a: 1 }
			}
		});
		expect(markdown).toBe([
			'---', 'type: article', 'title: "Trip \\"notes\\""', 'tags: ["travel", "rail"]',
			'syndicate-to: ["https://social.example.org/"]', 'post-status: draft',
			'fields:', '  "rating": "5"',
			'legs:', '  - {"transit-type": "train", "origin": "A"}',
			'attachments:', '  - file: "media/1a2b3c4d-aaaaaaaa.jpg"', '    type: "image/jpeg"', '    alt: "A view"',
			'site: "https://example.com/"', 'extra: {"a":1}', '---', '', 'Hello', '', 'world', ''
		].join('\n'));
	});

	test('an empty draft has front matter only', () => {
		expect(toMarkdown({ id: 'x', type: 'note', title: '', body: '', meta: {} })).toBe('---\ntype: note\n---\n');
	});

	test('names files by title and the id\'s first 8 characters', () => {
		expect(slug('Café — Über  Ideas!')).toBe('cafe-uber-ideas');
		expect(draftPath({ id: 'ABCDEF12-0000-4000-8000-000000000000', type: 'note', title: 'Hello there' }, '/drafts/')).toBe('drafts/hello-there-abcdef12.md');
		expect(draftPath({ id: 'ABCDEF12-0000-4000-8000-000000000000', type: 'checkin', title: '' }, '')).toBe('checkin-abcdef12.md');
	});
});
