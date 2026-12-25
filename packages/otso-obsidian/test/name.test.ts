import { describe, expect, test } from 'bun:test';
import { betterName, freeName, namesIn, noteName } from '../src/name';
import { HubClient } from '../src/hub';
import { appDraft, device, FakeHub, nextId } from './fakes';

const ID = 'ABCDEF12-0000-4000-8000-000000000000';
const draft = (fields: Partial<Parameters<typeof noteName>[0]> = {}) => ({ type: 'note', title: '', body: '', meta: {}, ...fields });

describe('note names', () => {
	test('the title, then the slug, then the first words, then the kind of post', () => {
		const all = draft({ title: 'An Omnivore’s Tour', meta: { slug: 'tour' }, body: 'It began with a sandwich, as these things often do.' });
		expect(noteName(all)).toBe('an-omnivores-tour');
		expect(noteName({ ...all, title: '' })).toBe('tour');
		expect(noteName({ ...all, title: '', meta: {} })).toBe('it-began-with-a-sandwich-as');
		expect(noteName(draft({ type: 'article' }))).toBe('article');
	});

	test('first words skip pictures, addresses, comments and Markdown marks', () => {
		expect(noteName(draft({ body: '![[cat.jpg]]\n\n%% later %%\nhttps://example.com/a\n## Hello **big** [world](https://example.com)' }))).toBe('hello-big-world');
		expect(noteName(draft({ body: '- [ ] Buy [[Shops/Milk|milk]]' }))).toBe('buy-milk');
		expect(noteName(draft({ body: '<p>Café <em>time</em></p>', meta: { html: true } }))).toBe('cafe-time');
	});

	test('a name Windows keeps for a device gets another word', () => {
		expect(noteName(draft({ title: 'Con' }))).toBe('con-post');
		expect(noteName(draft({ title: 'Console' }))).toBe('console');
	});

	test('names in any script, cut between words', () => {
		expect(noteName(draft({ title: '冬の光' }))).toBe('冬の光');
		expect(noteName(draft({ title: 'A review of every e-ink device I have ever owned and loved' }))).toBe('a-review-of-every-e-ink-device-i-have-ever-owned');
	});

	test('a number tells apart notes that would share a name, whatever their case', () => {
		expect(freeName('note', ['Note', 'note-2'])).toBe('note-3');
		expect(namesIn('Drafts', ['Drafts/a.md', 'Drafts/sub/b.md', 'c.md'])).toEqual(['a']);
	});

	test('only names Otso gave change', () => {
		const written = draft({ title: 'New title' });
		expect(betterName('note-abcdef12', ID, written, undefined)).toBe('new-title');
		expect(betterName('old-title', ID, written, 'old-title')).toBe('new-title');
		expect(betterName('My own name', ID, written, 'old-title')).toBeNull();
		expect(betterName('My own name', ID, written, undefined)).toBeNull();
		expect(betterName('new-title-2', ID, written, 'new-title-2')).toBeNull();
	});
});

describe('syncing named notes', () => {
	test('two drafts that would share a name both become notes', async () => {
		const hub = new FakeHub();
		const { engine, notes, state } = device(hub);
		const [a, b] = [nextId(), nextId()];
		await appDraft(hub, a, { title: 'Same', body: 'One' });
		await appDraft(hub, b, { title: 'Same', body: 'Two' });
		await engine.syncAll();
		expect([...notes.files.keys()].sort()).toEqual(['Drafts/same-2.md', 'Drafts/same.md']);
		expect(new Set([state.names![a], state.names![b]])).toEqual(new Set(['same', 'same-2']));
	});

	test('a note renamed while sync was off keeps its draft; a deleted one still deletes it', async () => {
		const hub = new FakeHub();
		const { engine, notes, state } = device(hub);
		const [kept, gone] = [nextId(), nextId()];
		await appDraft(hub, kept, { title: 'Kept', body: 'Text' });
		await appDraft(hub, gone, { title: 'Gone', body: 'Text' });
		await engine.syncAll();
		// No events reach the engine, as when sync is off or Obsidian is closed.
		notes.files.set('Drafts/renamed.md', notes.files.get('Drafts/kept.md')!);
		notes.files.delete('Drafts/kept.md');
		notes.files.delete('Drafts/gone.md');
		await engine.syncAll();
		const list = await new HubClient('https://hub.example.com', () => 'good', hub.http, hub.socket).list();
		expect(state.paths[kept]).toBe('Drafts/renamed.md');
		// Not even for a moment: other devices would trash their note.
		expect(hub.requests.filter(request => request.includes('DELETE')).map(request => request.includes(kept))).toEqual([false]);
		expect(list.find(item => item.id === kept)?.deleted).toBeFalsy();
		expect(list.find(item => item.id === gone)?.deleted ?? true).toBe(true);
		expect([...notes.files.keys()]).toEqual(['Drafts/renamed.md']);
	});

	test('a note renamed while a full sync runs keeps its draft', async () => {
		const hub = new FakeHub();
		const { engine, notes, state } = device(hub);
		const id = nextId();
		await appDraft(hub, id, { title: 'Before', body: 'Text' });
		await engine.syncAll();
		// The rename lands after the sync has read the note and before it takes the note's text in.
		const read = notes.read.bind(notes);
		notes.read = async path => {
			const text = await read(path);
			notes.read = read;
			notes.files.set('Drafts/after.md', text!);
			notes.files.delete(path);
			await engine.noteRenamed(path, 'Drafts/after.md');
			return text;
		};
		await engine.syncAll();
		await engine.syncAll();
		expect(state.paths[id]).toBe('Drafts/after.md');
		expect([...notes.files.keys()]).toEqual(['Drafts/after.md']);
		expect((await new HubClient('https://hub.example.com', () => 'good', hub.http, hub.socket).list()).find(item => item.id === id)?.deleted).toBeFalsy();
	});
});
