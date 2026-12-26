import { describe, expect, test } from 'bun:test';
import * as Automerge from '@automerge/automerge';
import { readNote } from '../src/note';
import { appDraft, device, FakeHub, nextId } from './fakes';

describe('sync engine', () => {
	test('a draft from another app becomes a note, and an edit in Obsidian reaches the hub', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { type: 'article', title: 'From the phone', body: 'Typed on Android', meta: { tags: ['otso'] } });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		const path = `Drafts/from-the-phone.md`;
		expect(state.paths[id]).toBe(path);
		const note = readNote(notes.files.get(path)!);
		expect(note.id).toBe(id);
		expect(note.fields).toEqual({ type: 'article', title: 'From the phone', body: 'Typed on Android', meta: { tags: ['otso'] } });

		notes.files.set(path, notes.files.get(path)!.replace('Typed on Android', 'Typed on Android, finished in Obsidian'));
		await engine.noteChanged(path);
		expect(String(hub.room(id).doc.body)).toBe('Typed on Android, finished in Obsidian');
	});

	test('line breaks typed at the end on another device stay when the note is read back', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Ends open', body: 'First line\n\n' });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		const path = state.paths[id]!;
		await engine.noteChanged(path);
		await engine.syncAll();
		expect(String(hub.room(id).doc.body)).toBe('First line\n\n');
		notes.files.set(path, notes.files.get(path)!.replace('First line', 'First line, edited'));
		await engine.noteChanged(path);
		expect(String(hub.room(id).doc.body)).toBe('First line, edited\n\n');
	});

	test('a new note in the folder becomes a draft with an id in its front matter', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Drafts/idea.md', '---\ntitle: An idea\ntags: [one]\n---\nWrite this up.\n');
		await engine.noteChanged('Drafts/idea.md');
		const id = Object.keys(state.paths)[0]!;
		expect(notes.files.get('Drafts/idea.md')).toContain(`otso-id: "${id}"`);
		const room = hub.room(id);
		expect(String(room.doc.title)).toBe('An idea');
		expect(String(room.doc.type)).toBe('note');
		expect(JSON.parse(JSON.stringify(room.doc.meta))).toEqual({ tags: ['one'] });
	});

	test('notes outside the folder and in its media folder are left alone', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Journal/today.md', 'Not a draft');
		notes.files.set('Drafts/media/readme.md', 'Not a draft either');
		await engine.syncAll();
		expect(Object.keys(state.paths)).toEqual([]);
		expect(hub.rooms.size).toBe(0);
	});

	test('two vaults editing the same draft both keep their words', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Shared', body: 'one two' });
		const a = device(hub), b = device(hub);
		await a.engine.syncAll(); await b.engine.syncAll();
		const path = a.state.paths[id]!;
		a.notes.files.set(path, a.notes.files.get(path)!.replace('one two', 'zero one two'));
		b.notes.files.set(path, b.notes.files.get(path)!.replace('one two', 'one two three'));
		await a.engine.noteChanged(path);
		await b.engine.noteChanged(path);
		await a.engine.remoteChanged({ id, type: 'note', title: 'Shared', modified: 0, deleted: false, heads: Automerge.getHeads(hub.room(id).doc) });
		expect(readNote(a.notes.files.get(path)!).fields.body).toBe('zero one two three');
		expect(readNote(b.notes.files.get(path)!).fields.body).toBe('zero one two three');
	});

	test('a note edited while the hub was unreachable is sent on the next sync', async () => {
		const hub = new FakeHub();
		const { notes, engine, state, logs } = device(hub);
		hub.offline = true;
		notes.files.set('Drafts/offline.md', 'Written on a plane');
		await engine.noteChanged('Drafts/offline.md');
		expect(logs.length).toBe(1);
		hub.offline = false;
		await engine.syncAll();
		const id = Object.keys(state.paths)[0]!;
		expect(String(hub.room(id).doc.body)).toBe('Written on a plane');
	});

	test('deleting a note deletes the draft everywhere; another vault trashes its copy', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Gone soon', body: 'x' });
		const a = device(hub), b = device(hub);
		await a.engine.syncAll(); await b.engine.syncAll();
		const path = a.state.paths[id]!;
		a.notes.files.delete(path);
		await a.engine.noteDeleted(path);
		expect(hub.room(id).doc.deleted).toBe(true);
		await b.engine.syncAll();
		expect(b.notes.trashed).toEqual([path]);
		expect(b.state.paths[id]).toBeUndefined();
	});

	test('a note changed here after another device deleted the draft brings it back', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Keep', body: 'first' });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		await hub.room(id).remove();
		const path = state.paths[id]!;
		notes.files.set(path, notes.files.get(path)!.replace('first', 'first, still wanted'));
		await engine.syncAll();
		expect(notes.files.has(path)).toBe(true);
		expect(hub.room(id).doc.deleted).toBe(false);
		expect(String(hub.room(id).doc.body)).toBe('first, still wanted');
	});

	test('a draft deleted on a phone stays deleted when its note was never touched', async () => {
		const hub = new FakeHub();
		const id = nextId();
		// The phone apps write an empty social-copy into every draft; a note has no way to say it.
		await appDraft(hub, id, { title: 'Unwanted', body: 'x', meta: { tags: ['one'], 'social-copy': {} } });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		const path = state.paths[id]!;
		const before = Automerge.getHeads(hub.room(id).doc);
		await engine.noteChanged(path);
		await engine.syncAll();
		expect(Automerge.getHeads(hub.room(id).doc)).toEqual(before);

		await hub.room(id).remove();
		await engine.remoteChanged({ id, type: 'note', title: 'Unwanted', modified: 0, deleted: true, heads: Automerge.getHeads(hub.room(id).doc) });
		expect(hub.room(id).doc.deleted).toBe(true);
		expect(notes.trashed).toEqual([path]);
	});

	test('moving a note out of the folder (after publishing) removes the draft', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Drafts/post.md', 'Publish me');
		await engine.noteChanged('Drafts/post.md');
		const id = Object.keys(state.paths)[0]!;
		notes.files.set('Published/post.md', notes.files.get('Drafts/post.md')!);
		notes.files.delete('Drafts/post.md');
		await engine.noteRenamed('Drafts/post.md', 'Published/post.md');
		expect(hub.room(id).doc.deleted).toBe(true);
		expect(state.paths[id]).toBeUndefined();
	});

	test('a draft posted elsewhere goes to the trash here even when its note changed before the post arrived', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Posted', body: 'first' });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		await hub.room(id).remove(Date.now(), true);
		const path = state.paths[id]!;
		notes.files.set(path, notes.files.get(path)!.replace('first', 'first, typed late'));
		await engine.syncAll();
		expect(notes.trashed).toEqual([path]);
		expect(state.paths[id]).toBeUndefined();
		expect(hub.room(id).doc.deleted).toBe(true);
		// What was typed here is kept in the draft's history on the hub.
		expect(String(hub.room(id).doc.body)).toBe('first, typed late');
	});

	test('a draft posted elsewhere stays here until its late changes reach the hub', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Posted', body: 'first' });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		await hub.room(id).remove(Date.now(), true);
		const path = state.paths[id]!;
		notes.files.set(path, notes.files.get(path)!.replace('first', 'first, typed late'));
		hub.failPosts = true;
		await engine.syncAll();
		expect(notes.trashed).toEqual([]);
		expect(state.paths[id]).toBe(path);
		hub.failPosts = false;
		await engine.syncAll();
		expect(notes.trashed).toEqual([path]);
		expect(String(hub.room(id).doc.body)).toBe('first, typed late');
	});

	test('publishing here deletes the draft as posted, so another device\'s late edit can\'t bring it back', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Drafts/post.md', 'Publish me');
		await engine.noteChanged('Drafts/post.md');
		const id = Object.keys(state.paths)[0]!;
		await engine.notePosted('Drafts/post.md');
		notes.files.set('Published/post.md', notes.files.get('Drafts/post.md')!);
		notes.files.delete('Drafts/post.md');
		await engine.noteRenamed('Drafts/post.md', 'Published/post.md');
		expect(hub.room(id).doc.posted).toBeGreaterThan(0);
		expect(state.posted?.[id]).toBeUndefined();
		const late = Automerge.change(Automerge.clone(hub.room(id).doc), draft => { draft.deleted = false; });
		await hub.room(id).merge(Automerge.save(late));
		expect(hub.room(id).doc.deleted).toBe(true);
	});

	test('a renamed note keeps its draft', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Drafts/a.md', 'Text');
		await engine.noteChanged('Drafts/a.md');
		const id = Object.keys(state.paths)[0]!;
		notes.files.set('Drafts/b.md', notes.files.get('Drafts/a.md')!);
		notes.files.delete('Drafts/a.md');
		await engine.noteRenamed('Drafts/a.md', 'Drafts/b.md');
		expect(state.paths[id]).toBe('Drafts/b.md');
		await engine.syncAll();
		expect(hub.room(id).doc.deleted).toBeFalsy();
	});

	test('a file the apps synced into the vault another way is matched by the id at the end of its name', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Twice', body: 'same' });
		const { notes, engine, state } = device(hub);
		const path = `Drafts/twice-${id.slice(0, 8).toLowerCase()}.md`;
		notes.files.set(path, '---\ntype: note\ntitle: "Twice"\n---\n\nsame\n');
		await engine.syncAll();
		expect(state.paths[id]).toBe(path);
		expect([...notes.files.keys()]).toEqual([path]);
	});

	test('when most notes are missing at once, nothing is deleted on the hub', async () => {
		const hub = new FakeHub();
		const { notes, engine, logs } = device(hub);
		for (const name of ['a', 'b', 'c', 'd', 'e']) { notes.files.set(`Drafts/${name}.md`, name); await engine.noteChanged(`Drafts/${name}.md`); }
		notes.files.clear();
		await engine.syncAll();
		expect([...hub.rooms.values()].every(room => !room.doc.deleted)).toBe(true);
		expect(logs.at(-1)).toContain('missing');
	});

	test('a note copied with its id becomes a draft of its own', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Drafts/a.md', 'Original');
		await engine.noteChanged('Drafts/a.md');
		notes.files.set('Drafts/a 1.md', notes.files.get('Drafts/a.md')!.replace('Original', 'Copy'));
		await engine.noteChanged('Drafts/a 1.md');
		const ids = Object.keys(state.paths);
		expect(ids.length).toBe(2);
		expect(readNote(notes.files.get('Drafts/a 1.md')!).id).toBe(ids.find(id => state.paths[id] === 'Drafts/a 1.md')!);
	});

	test('live: typing in another app shows up in the open note, and typing here reaches it', async () => {
		const hub = new FakeHub();
		const id = nextId();
		let phone = await appDraft(hub, id, { title: 'Live', body: 'Hello' });
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		const path = state.paths[id]!;
		await engine.openLive(path);
		await hub.settle();
		expect(engine.isLive(path)).toBe(true);

		// The phone types, over its own sync with the room.
		phone = Automerge.change(phone, draft => Automerge.splice(draft, ['body'], 5, 0, ' from the phone'));
		await hub.room(id).merge(Automerge.save(phone));
		await hub.settle();
		expect(readNote(notes.files.get(path)!).fields.body).toBe('Hello from the phone');

		notes.files.set(path, notes.files.get(path)!.replace('Hello', 'Hi'));
		await engine.noteChanged(path);
		await hub.settle();
		expect(String(hub.room(id).doc.body)).toBe('Hi from the phone');
		engine.closeLive();
	});

	test('a refused sign-in is reported, not swallowed', async () => {
		const hub = new FakeHub();
		const { engine } = device(hub, 'Drafts', 'expired');
		await expect(engine.syncAll()).rejects.toThrow('Sign in again');
	});

	test('a note copied while Obsidian was closed becomes a draft of its own on the next full sync', async () => {
		const hub = new FakeHub();
		const { notes, engine, state } = device(hub);
		notes.files.set('Drafts/a.md', 'Original');
		await engine.noteChanged('Drafts/a.md');
		const id = Object.keys(state.paths)[0]!;
		notes.files.set('Drafts/a copy.md', notes.files.get('Drafts/a.md')!.replace('Original', 'Copy'));
		await engine.syncAll();
		await engine.syncAll();
		expect(Object.keys(state.paths).length).toBe(2);
		expect(state.paths[id]).toBe('Drafts/a.md');
		expect(String(hub.room(id).doc.body)).toBe('Original');
		expect(readNote(notes.files.get('Drafts/a.md')!).fields.body).toBe('Original');
		expect(readNote(notes.files.get('Drafts/a copy.md')!).fields.body).toBe('Copy');
	});

	test('typing while a change is on its way to the hub isn’t overwritten by the hub’s answer', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Busy', body: 'one' });
		// The client keeps the hub's http, so the typing hook goes in before the device is made.
		const http = hub.http;
		let typing: (() => void) | null = null;
		hub.http = async request => {
			if (request.method === 'POST' && typing) { typing(); typing = null; }
			return http(request);
		};
		const { notes, engine, state } = device(hub);
		await engine.syncAll();
		const path = state.paths[id]!;
		// Another device adds a word; then this vault types, and keeps typing while its POST is out.
		const phone = Automerge.change(Automerge.load<Record<string, unknown>>(hub.room(id).save()), draft => Automerge.splice(draft, ['body'], 0, 0, 'zero '));
		await hub.room(id).merge(Automerge.save(phone));
		typing = () => notes.files.set(path, notes.files.get(path)!.replace('one two', 'one two three'));
		notes.files.set(path, notes.files.get(path)!.replace('one', 'one two'));
		await engine.noteChanged(path);
		expect(readNote(notes.files.get(path)!).fields.body).toBe('zero one two three');
		await engine.noteChanged(path);
		expect(String(hub.room(id).doc.body)).toBe('zero one two three');
	});
});
