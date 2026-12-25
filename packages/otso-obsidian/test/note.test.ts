import { describe, expect, test } from 'bun:test';
import * as Automerge from '@automerge/automerge';
import { applyFields, empty, readDoc } from '../src/doc';
import { changeType, keepEdges, readNote, sameFields, updateNote, writeNote } from '../src/note';

const ID = 'ABCDEF12-0000-4000-8000-000000000000';

describe('notes', () => {
	test('reads front matter the way Obsidian’s Properties panel writes it', () => {
		const note = readNote([
			'---', 'type: article', 'title: Hello there', 'tags:', '  - "#indieweb"', '  - otso', 'slug: hello', 'published: 2026-12-15T10:00:00Z',
			'post-status: draft', 'html: false', 'fields:', '  rating: 4', '  empty: ""', 'Due Date: 2026-12-20', `otso-id: ${ID.toLowerCase()}`, '---', '', 'Body text.', ''
		].join('\n'));
		expect(note.id).toBe(ID);
		expect(note.fields).toEqual({
			type: 'article', title: 'Hello there', body: 'Body text.',
			meta: { tags: ['indieweb', 'otso'], slug: 'hello', published: '2026-12-15T10:00:00Z', 'post-status': 'draft', fields: { rating: '4' } }
		});
	});

	test('a note without front matter is a note draft of its text', () => {
		expect(readNote('Just a thought\n').fields).toEqual({ type: 'note', title: '', body: 'Just a thought', meta: {} });
	});

	test('a written note reads back as the same draft, in the apps’ format with the id added', () => {
		const draft = { id: ID, type: 'reply', title: '', body: 'Nice post!', meta: { target: 'https://example.com/post', tags: ['a', 'b'], 'syndicate-to': ['https://social.example.org/'], legs: [{ origin: 'JFK', destination: 'LHR' }], extra: { n: 1 } } };
		const text = writeNote(draft);
		expect(text).toStartWith('---\ntype: reply\ntarget: "https://example.com/post"\ntags: ["a", "b"]\n');
		expect(text).toContain(`otso-id: "${ID}"\n---\n\nNice post!\n`);
		const back = readNote(text);
		expect(back.id).toBe(ID);
		expect(sameFields(back.fields, draft)).toBe(true);
	});

	test('a body-only change keeps the note’s own front matter text', () => {
		const current = `---\ntitle: Keep me\ntags:\n  - one\notso-id: ${ID}\n---\n\nOld body\n`;
		const updated = updateNote(current, { id: ID, type: 'note', title: 'Keep me', body: 'New body', meta: { tags: ['one'] } });
		expect(updated).toBe(`---\ntitle: Keep me\ntags:\n  - one\notso-id: ${ID}\n---\n\nNew body\n`);
	});

	test('a property change rewrites the front matter but keeps properties that don’t sync', () => {
		const current = `---\ntitle: Old\nDue Date: 2026-12-20\notso-id: ${ID}\n---\nBody\n`;
		const updated = updateNote(current, { id: ID, type: 'note', title: 'New', body: 'Body', meta: {} });
		expect(updated).toContain('title: "New"');
		expect(updated).toContain('Due Date: 2026-12-20');
		expect(readNote(updated).fields.title).toBe('New');
	});
});

describe('changing the type', () => {
	test('a kind that responds to an address gets a target to fill in, and keeps one it has', () => {
		const front: Record<string, unknown> = { type: 'note', tags: ['a'], 'otso-id': ID };
		changeType(front, 'reply');
		expect(front).toEqual({ type: 'reply', target: '', tags: ['a'], 'otso-id': ID });
		front.target = 'https://example.com/post';
		changeType(front, 'bookmark');
		expect(front.target).toBe('https://example.com/post');
	});

	test('an empty target goes with the type that needed it; a filled one stays', () => {
		const empty: Record<string, unknown> = { type: 'reply', target: '' };
		changeType(empty, 'note');
		expect(empty).toEqual({ type: 'note' });
		const filled: Record<string, unknown> = { type: 'reply', target: 'https://example.com/post' };
		changeType(filled, 'note');
		expect(filled).toEqual({ type: 'note', target: 'https://example.com/post' });
	});

	test('a note with no type yet gets one', () => {
		const front: Record<string, unknown> = {};
		changeType(front, 'article');
		expect(front).toEqual({ type: 'article' });
	});
});

describe('documents', () => {
	test('a note becomes a document laid out as the Android writer lays it out', () => {
		const doc = applyFields(empty(), ID, { type: 'note', title: 'T', body: 'Hello', meta: { slug: 's', tags: ['x'], html: true, fields: { a: 'b' } } }, 1000);
		expect(doc.id).toBeInstanceOf(Automerge.ImmutableString);
		expect(doc.type).toBeInstanceOf(Automerge.ImmutableString);
		expect(typeof doc.title).toBe('string');
		expect(typeof doc.body).toBe('string');
		const meta = doc.meta as Record<string, unknown> & { tags: unknown[]; fields: Record<string, unknown> };
		expect(meta.slug).toBeInstanceOf(Automerge.ImmutableString);
		expect(meta.tags[0]).toBeInstanceOf(Automerge.ImmutableString);
		expect(meta.fields.a).toBeInstanceOf(Automerge.ImmutableString);
		expect(meta.html).toBe(true);
		expect(doc.created).toBe(1000);
		expect(readDoc(doc, ID)).toEqual({ id: ID, type: 'note', title: 'T', body: 'Hello', meta: { slug: 's', tags: ['x'], html: true, fields: { a: 'b' } } });
	});

	test('no change, no new change; edits on two devices to different parts both survive', () => {
		const base = applyFields(empty(), ID, { type: 'note', title: 'T', body: 'Hello world', meta: { slug: 's' } }, 1000);
		expect(applyFields(base, ID, { type: 'note', title: 'T', body: 'Hello world', meta: { slug: 's' } }, 2000)).toBe(base);
		const phone = applyFields(Automerge.clone(base), ID, { type: 'note', title: 'T', body: 'Hello there world', meta: { slug: 's' } }, 2000);
		const vault = applyFields(Automerge.clone(base), ID, { type: 'note', title: 'T', body: 'Hello world!', meta: { slug: 's', tags: ['new'] } }, 2000);
		const merged = Automerge.merge(phone, vault);
		expect(readDoc(merged, ID).body).toBe('Hello there world!');
		expect(readDoc(merged, ID).meta).toEqual({ slug: 's', tags: ['new'] });
	});

	test('blank lines a note leaves out at the ends are kept from the draft', () => {
		expect(keepEdges('Hello\n\n', 'Hello')).toBe('Hello\n\n');
		expect(keepEdges('\nHello\n', 'Hello there')).toBe('\nHello there\n');
		expect(keepEdges('Hello\n', '')).toBe('');
		expect(keepEdges('\n\n', '')).toBe('\n\n');
		expect(keepEdges('\n\n', 'New')).toBe('New');
		expect(keepEdges('Hello  ', 'Hello  ')).toBe('Hello  ');
	});

	test('a property removed in the note is removed from the document', () => {
		const base = applyFields(empty(), ID, { type: 'note', title: '', body: '', meta: { slug: 's', tags: ['a'] } }, 1000);
		const after = applyFields(base, ID, { type: 'note', title: '', body: '', meta: { tags: ['a'] } }, 2000);
		expect(readDoc(after, ID).meta).toEqual({ tags: ['a'] });
	});
});

describe('the drafts Base', () => {
	test('is valid YAML with a drafts table, a board by type and a published table', async () => {
		const { parse } = await import('yaml');
		const { draftsBase } = await import('../src/base');
		const base = parse(draftsBase("My Drafts", 'Published')) as { views: { type: string; name: string; filters: string }[] };
		expect(base.views.map(view => `${view.type}:${view.name}`)).toEqual(['table:Drafts', 'kanban:By type', 'table:Published']);
		expect(base.views[0]!.filters).toBe('file.inFolder("My Drafts")');
	});
});
