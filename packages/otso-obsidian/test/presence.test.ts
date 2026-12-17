import { describe, expect, test } from 'bun:test';
import { readNote } from '../src/note';
import { bodyToNote, codePoints, mapOffset, noteToBody, parsePresence, presenceFrame, utf16Offset } from '../src/presence';
import { appDraft, device, FakeHub, nextId } from './fakes';
import type { RemoteCursor } from '../src/presence';

const note = '---\ntype: note\notso-id: "X"\n---\n\nHello 😀 world\n';

describe('presence', () => {
	test('frames are read and written as the hub relays them', () => {
		expect(parsePresence('{"type":"presence","peer":"p","name":"iPhone","cursor":"c","index":4}')).toEqual({ peer: 'p', name: 'iPhone', cursor: 'c', index: 4 });
		expect(parsePresence('{"type":"presence","peer":"p","gone":true}')).toEqual({ peer: 'p', gone: true });
		expect(parsePresence('{"type":"changed"}')).toBeNull();
		expect(parsePresence('pong')).toBeNull();
		expect(JSON.parse(presenceFrame('Obsidian', null, 3))).toEqual({ type: 'presence', name: 'Obsidian', index: 3 });
	});

	test('indexes count code points, offsets UTF-16 units', () => {
		const text = 'a😀b';
		expect(codePoints(text, 3)).toBe(2);
		expect(utf16Offset(text, 2)).toBe(3);
		expect(utf16Offset(text, 9)).toBe(4);
	});

	test('a caret is carried through text written in from another device', () => {
		expect(mapOffset('Hello world', 'Oh, Hello world', 6)).toBe(10);
		expect(mapOffset('Hello world', 'Hello world, friend', 6)).toBe(6);
		expect(mapOffset('Hello world', 'Hello there', 8)).toBe(11);
	});

	test('a caret in the note is the same place in the draft body, past its leading blank lines', () => {
		const start = note.indexOf('Hello');
		expect(noteToBody(note, start + 6, 'Hello 😀 world')).toBe(6);
		expect(noteToBody(note, start + 6, '\n\nHello 😀 world\n')).toBe(8);
		expect(noteToBody(note, 5, 'Hello 😀 world')).toBeNull(); // in the front matter
		expect(noteToBody(note, start, 'Hello there')).toBeNull(); // typing not taken in yet
		expect(bodyToNote(note, '\n\nHello 😀 world\n', 8)).toBe(start + 6);
		expect(bodyToNote(note, 'Hello 😀 world', 999)).toBe(start + 'Hello 😀 world'.length);
	});
});

describe('live cursors', () => {
	test('two vaults on one draft see each other’s caret, and it follows the text', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Cursors', body: 'Hello world' });
		const seen: Record<string, RemoteCursor[]> = {};
		const a = device(hub, 'Drafts', 'good', { deviceName: () => 'Mac mini' });
		const b = device(hub, 'Drafts', 'good', { deviceName: () => 'MacBook', onCursors: (_path, cursors) => { seen.b = cursors; } });
		await a.engine.syncAll();
		await b.engine.syncAll();
		const pathA = a.state.paths[id]!;
		const pathB = b.state.paths[id]!;
		await a.engine.openLive(pathA);
		await b.engine.openLive(pathB);
		await hub.settle();

		const textA = a.notes.files.get(pathA)!;
		await a.engine.moveCaret(pathA, textA.indexOf('world'));
		await hub.settle();
		const textB = b.notes.files.get(pathB)!;
		expect(seen.b?.length).toBe(1);
		expect(seen.b![0]!.name).toBe('Mac mini');
		expect(seen.b![0]!.offset).toBe(textB.indexOf('world'));

		// B types before A's caret: A's caret stays on "world" there, as it does in B's own note.
		b.notes.files.set(pathB, textB.replace('Hello', 'Hello there,'));
		await b.engine.noteChanged(pathB);
		await hub.settle();
		const after = b.notes.files.get(pathB)!;
		expect(readNote(a.notes.files.get(pathA)!).fields.body).toBe('Hello there, world');
		expect(seen.b![0]!.offset).toBe(after.indexOf('world'));

		// A types with its caret: the editor moves the caret before the typing is taken in, so the
		// caret goes out once the document has the typing.
		const typed = a.notes.files.get(pathA)!.replace('world', 'world!');
		a.notes.files.set(pathA, typed);
		await a.engine.moveCaret(pathA, typed.indexOf('!') + 1);
		await a.engine.noteChanged(pathA);
		await hub.settle();
		const latest = b.notes.files.get(pathB)!;
		expect(readNote(latest).fields.body).toBe('Hello there, world!');
		expect(seen.b![0]!.offset).toBe(latest.indexOf('!') + 1);

		// A types and moves its caret, but B's change arrives before A's own debounced pickup:
		// the receive takes A's typing in, and the caret that waited for it still goes out.
		const typedAgain = a.notes.files.get(pathA)!.replace('world!', 'world!?');
		a.notes.files.set(pathA, typedAgain);
		await a.engine.moveCaret(pathA, typedAgain.indexOf('?') + 1);
		const textB2 = b.notes.files.get(pathB)!;
		b.notes.files.set(pathB, textB2.replace('Hello', 'Oh, Hello'));
		await b.engine.noteChanged(pathB);
		await hub.settle();
		await a.engine.noteChanged(pathA);
		await hub.settle();
		const final = b.notes.files.get(pathB)!;
		expect(readNote(final).fields.body).toBe('Oh, Hello there, world!?');
		expect(seen.b![0]!.offset).toBe(final.indexOf('?') + 1);

		a.engine.closeLive();
		await hub.settle();
		expect(seen.b).toEqual([]);
		b.engine.closeLive();
	});

	test('an app that sends only an index in code points is placed by it, and a newcomer hears who is there', async () => {
		const hub = new FakeHub();
		const id = nextId();
		await appDraft(hub, id, { title: 'Emoji', body: '😀😀 tail' });
		const phone = hub.socket(`wss://hub.example.com/v1/drafts/${id}/sync`, ['otso-drafts']);
		await hub.settle();
		phone.send(JSON.stringify({ type: 'presence', name: 'Light Phone', index: 3 }));
		await hub.settle();

		let cursors: RemoteCursor[] = [];
		const vault = device(hub, 'Drafts', 'good', { onCursors: (_path, list) => { cursors = list; } });
		await vault.engine.syncAll();
		const path = vault.state.paths[id]!;
		await vault.engine.openLive(path);
		await hub.settle();
		const text = vault.notes.files.get(path)!;
		expect(cursors.map(c => [c.name, c.offset])).toEqual([['Light Phone', text.indexOf(' tail') + 1]]);
		vault.engine.closeLive();
		phone.close();
	});
});
