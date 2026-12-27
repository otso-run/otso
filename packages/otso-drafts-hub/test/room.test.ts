import { describe, expect, test } from 'bun:test';
import * as Automerge from '@automerge/automerge';
import { DraftRoom, markdown, path, summary as summarize, type DraftDoc, type RoomStorage } from '../src/room';

const ID = 'ABCDEF12-0000-4000-8000-000000000000';

function memory(): RoomStorage & { data: Map<string, Uint8Array> } {
	const data = new Map<string, Uint8Array>();
	return {
		data,
		get: async key => data.get(key),
		put: async (key, value) => { data.set(key, value); },
		delete: async keys => { for (const key of keys) data.delete(key); },
		list: async prefix => [...data.keys()].filter(key => key.startsWith(prefix))
	};
}

/** A device: its own copy of the document, synced with the room over a pretend socket. */
class Device {
	doc: Automerge.Doc<DraftDoc>;
	sync = Automerge.initSyncState();
	inbox: Uint8Array[] = [];
	constructor(readonly name: string, readonly room: DraftRoom, doc?: Automerge.Doc<DraftDoc>) {
		this.doc = doc ?? Automerge.init<DraftDoc>();
		room.connect(name, message => this.inbox.push(message));
	}
	edit(work: (draft: DraftDoc) => void) { this.doc = Automerge.change(this.doc, work); }
	/** Sends what the room lacks and takes in what the room sent, until both sides are quiet. */
	async settle(others: Device[] = []) {
		for (let round = 0; round < 10; round++) {
			let busy = false;
			for (const device of [this, ...others]) {
				for (const message of device.inbox.splice(0)) { [device.doc, device.sync] = Automerge.receiveSyncMessage(device.doc, device.sync, message); busy = true; }
				const [sync, message] = Automerge.generateSyncMessage(device.doc, device.sync);
				device.sync = sync;
				if (message) { await this.room.receive(device.name, message); busy = true; }
			}
			if (!busy) return;
		}
	}
}

describe('DraftRoom', () => {
	test('two devices typing into one draft at once both keep their words', async () => {
		const changes: number[] = [];
		const room = new DraftRoom(ID, memory(), () => { changes.push(1); });
		const phone = new Device('phone', room);
		phone.edit(draft => { draft.id = ID; draft.type = 'note'; draft.title = ''; draft.body = 'Hello'; draft.meta = {}; });
		await phone.settle();
		const tablet = new Device('tablet', room);
		await tablet.settle();
		expect(tablet.doc.body).toBe('Hello');

		phone.edit(draft => Automerge.splice(draft, ['body'], 5, 0, ' from the phone'));
		tablet.edit(draft => Automerge.splice(draft, ['body'], 0, 0, 'Typed: '));
		await phone.settle([tablet]);
		expect(room.doc.body).toBe('Typed: Hello from the phone');
		expect(phone.doc.body).toBe(room.doc.body!);
		expect(tablet.doc.body).toBe(room.doc.body!);
		expect(changes.length).toBeGreaterThan(0);
	});

	test('keeps the document across a restart, and compacts its chunks', async () => {
		const storage = memory();
		const room = new DraftRoom(ID, storage);
		const phone = new Device('phone', room);
		phone.edit(draft => { draft.body = ''; });
		for (let i = 0; i < 70; i++) { phone.edit(draft => Automerge.splice(draft, ['body'], i, 0, 'x')); await phone.settle(); }
		expect(storage.data.has('doc')).toBe(true);
		expect([...storage.data.keys()].filter(key => key.startsWith('chunk:')).length).toBeLessThan(64);
		const again = new DraftRoom(ID, storage);
		await again.load();
		expect(again.doc.body).toBe('x'.repeat(70));
	});

	test('merges a document sent without a socket, ignoring changes it has', async () => {
		const room = new DraftRoom(ID, memory());
		let doc = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.title = 'Offline'; draft.body = 'one'; });
		expect(await room.merge(Automerge.save(doc))).toBe(true);
		expect(await room.merge(Automerge.save(doc))).toBe(false);
		doc = Automerge.change(doc, draft => Automerge.splice(draft, ['body'], 3, 0, ' two'));
		expect(await room.merge(Automerge.saveIncremental(doc))).toBe(true);
		expect(room.doc.body).toBe('one two');
	});

	test('a delete reaches connected devices, and history can show the draft before it', async () => {
		const room = new DraftRoom(ID, memory());
		const phone = new Device('phone', room);
		phone.edit(draft => { draft.title = 'Keep'; draft.body = 'text'; });
		await phone.settle();
		const before = Automerge.getHeads(room.doc);
		expect(await room.remove(1_700_000_000_000)).toBe(true);
		await phone.settle();
		expect(phone.doc.deleted).toBe(true);
		const history = room.history();
		expect(history.at(-1)?.message).toBe('Delete draft');
		expect(room.at(before).deleted).toBeUndefined();
		expect(await room.remove()).toBe(false);
	});
});

describe('posted drafts', () => {
	test('a draft posted on one device stays deleted when another device that hadn\'t heard keeps typing into it', async () => {
		const room = new DraftRoom(ID, memory());
		const phone = new Device('phone', room);
		phone.edit(draft => { draft.id = ID; draft.title = 'Post me'; draft.body = 'Hello'; });
		await phone.settle();
		// The tablet has the draft, then goes quiet: it hasn't heard of the post when it types again.
		const tablet = new Device('tablet', room, Automerge.clone(phone.doc));
		await tablet.settle();
		room.disconnect('tablet');

		expect(await room.remove(1_700_000_000_000, true)).toBe(true);
		expect(room.doc.deleted).toBe(true);
		expect(room.doc.posted).toBe(1_700_000_000_000);
		expect(summarize(room.doc, ID)).toMatchObject({ deleted: true, posted: 1_700_000_000_000 });

		// The tablet's edit, and even one that brings the draft back as the apps do for a plain delete, are kept in the
		// history, but the draft stays deleted.
		tablet.edit(draft => { Automerge.splice(draft, ['body'], 5, 0, ' again'); draft.deleted = false; });
		await room.merge(Automerge.save(tablet.doc));
		expect(room.doc.deleted).toBe(true);
		expect(room.doc.body).toBe('Hello again');
		expect(summarize(room.doc, ID).deleted).toBe(true);

		// Live, too.
		const late = new Device('late', room, Automerge.clone(tablet.doc));
		late.edit(draft => { draft.deleted = false; });
		await late.settle();
		expect(room.doc.deleted).toBe(true);
		expect(late.doc.deleted).toBe(true);
	});

	test('a plain delete can still be undone by an edit, and posting a deleted draft marks it posted', async () => {
		const room = new DraftRoom(ID, memory());
		const phone = new Device('phone', room);
		phone.edit(draft => { draft.title = 'Maybe'; draft.body = 'text'; });
		await phone.settle();
		expect(await room.remove(1_700_000_000_000)).toBe(true);
		await phone.settle();
		phone.edit(draft => { draft.deleted = false; });
		await phone.settle();
		expect(room.doc.deleted).toBe(false);

		expect(await room.remove(1_700_000_000_000)).toBe(true);
		expect(await room.remove(1_700_000_000_001, true)).toBe(true);
		expect(room.doc.posted).toBe(1_700_000_000_001);
		expect(await room.remove(1_700_000_000_002, true)).toBe(false);
	});

	test('a document that arrives already posted, as the Light Phone sends one, stays deleted', async () => {
		const room = new DraftRoom(ID, memory());
		let doc = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.title = 'Light'; draft.body = 'posted'; });
		await room.merge(Automerge.save(doc));
		const other = Automerge.clone(doc);
		doc = Automerge.change(doc, draft => { draft.deleted = true; draft.posted = 1_700_000_000_000; });
		await room.merge(Automerge.save(doc));
		// Another device's concurrent undelete loses to the post.
		const revived = Automerge.change(Automerge.change(other, draft => { draft.deleted = true; }), draft => { draft.deleted = false; });
		await room.merge(Automerge.save(revived));
		expect(room.doc.deleted).toBe(true);
	});
});

describe('scalar strings', () => {
	test('a draft whose id and type are scalar strings, as Android writes them, reads as plain strings', async () => {
		const room = new DraftRoom(ID, memory());
		const doc = Automerge.change(Automerge.init<DraftDoc>(), draft => {
			draft.id = new Automerge.ImmutableString(ID);
			draft.type = new Automerge.ImmutableString('article');
			draft.title = 'Scalar fields';
			draft.body = 'Body';
			draft.meta = { slug: new Automerge.ImmutableString('scalar') } as never;
		});
		await room.merge(Automerge.save(doc));
		const summary = summarize(room.doc, ID);
		expect(summary.id).toBe(ID);
		expect(summary.type).toBe('article');
		expect(typeof summary.title).toBe('string');
		expect(path(room.doc, ID, 'drafts')).toBe('drafts/scalar-fields-abcdef12.md');
		expect(markdown(room.doc, ID)).toContain('type: article\ntitle: "Scalar fields"\nslug: "scalar"');
	});

	test('a device whose socket is gone does not stop another device\'s change', async () => {
		const room = new DraftRoom('draft', memory());
		let broken = false;
		const got: Uint8Array[] = [];
		room.connect('asleep', () => { if (broken) throw new TypeError('WebSocket is closed'); });
		room.connect('awake', message => got.push(message));
		broken = true;
		const doc = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.body = 'typed'; });
		await room.merge(Automerge.save(doc));
		expect(room.doc.body).toBe('typed');
		expect(got.length).toBeGreaterThan(1);
		expect([...room.peers.keys()]).toEqual(['awake']);
	});
});
