import { beforeEach, describe, expect, test } from 'bun:test';
import * as Automerge from '@automerge/automerge';
import type { ContentStore } from '@otso/core';
import { draftsHub, DraftIndexObject, DraftRoomObject, type DraftDoc, type HubEnv } from '../src/index';
import { FakeNamespace, FakeSocket, FakeState } from './fakes';

const ID = 'ABCDEF12-0000-4000-8000-000000000000';
const TOKEN = 'good-token';

/** A content store in memory that writes like GitHub: each file has a revision, and a write must name the current one. */
class MemoryStore implements ContentStore {
	files = new Map<string, { content: string; sha: string }>();
	commits: string[] = [];
	private n = 0;
	async head() { return `head-${this.commits.length}`; }
	async paths() { return new Set(this.files.keys()); }
	async read(path: string) { const file = this.files.get(path); return file ? { path, ...file } : null; }
	async readMany(paths: string[]) { return (await Promise.all(paths.map(path => this.read(path)))).filter(file => !!file); }
	async write(path: string, content: string, options: { sha?: string; message: string; from?: string; expectedHead?: string }) {
		const existing = this.files.get(path);
		if (!options.from && existing && existing.sha !== options.sha) throw Object.assign(new Error('conflict'), { outcome: 'conflict', status: 409 });
		if (options.from) this.files.delete(options.from);
		const sha = `sha-${++this.n}`;
		this.files.set(path, { content, sha });
		this.commits.push(options.message);
		return { sha, commit: `c${this.n}` };
	}
	async writeMany(): Promise<{ commit: string }> { throw new Error('unused'); }
	async remove(path: string, options: { sha: string; message: string }) { this.files.delete(path); this.commits.push(options.message); }
}

let indexState: FakeState, env: HubEnv, store: MemoryStore, rooms: FakeNamespace<DraftRoomObject>, states: Map<string, FakeState>, index: DraftIndexObject, pairs: { client: FakeSocket; server: FakeSocket }[];

const introspection = (async (_url: string, init: RequestInit) => {
	const token = new URLSearchParams(String(init.body)).get('token');
	return Response.json(token === TOKEN ? { active: true, me: 'https://example.com/', scope: 'create update media', client_id: 'https://app.example.com/' } : { active: false });
}) as unknown as typeof fetch;

const hub = draftsHub({ fetcher: introspection });
const call = (path: string, init: RequestInit = {}, token = TOKEN) =>
	hub.fetch(new Request(`https://hub.example.com${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> ?? {}) } }), env);

beforeEach(() => {
	store = new MemoryStore();
	states = new Map();
	pairs = [];
	const pair = () => { const p = { client: new FakeSocket(), server: new FakeSocket() }; pairs.push(p); return p; };
	indexState = new FakeState();
	env = {
		ME: 'https://example.com/', INTROSPECTION_ENDPOINT: 'https://example.com/auth/introspect',
		GITHUB_REPOSITORY: 'example/drafts', GITHUB_TOKEN: 'x', GITHUB_FOLDER: 'drafts', SNAPSHOT_AFTER: '30',
		DRAFT_INDEX: new FakeNamespace(() => (index = new DraftIndexObject(indexState, env, pair))),
		DRAFT_ROOMS: undefined as never
	};
	rooms = new FakeNamespace(name => { const state = states.get(name) ?? new FakeState(); states.set(name, state); return new DraftRoomObject(state, env, pair, () => store); });
	env.DRAFT_ROOMS = rooms;
});

async function post(doc: Automerge.Doc<DraftDoc>) {
	const response = await call(`/v1/drafts/${ID}`, { method: 'POST', body: Automerge.save(doc) as Uint8Array<ArrayBuffer> });
	expect(response.status).toBe(200);
	return Automerge.load<DraftDoc>(new Uint8Array(await response.arrayBuffer()));
}
const settle = async () => { for (const state of states.values()) await Promise.all(state.pending); };

describe('drafts hub', () => {
	test('writes an app\'s crash report to the logs, only with a good token', async () => {
		const logged: string[] = [];
		const original = console.error;
		console.error = (line: string) => { logged.push(line); };
		try {
			const body = JSON.stringify({ app: 'lightphone', version: '0.3.2', report: 'IllegalArgumentException at Editor' });
			expect((await call('/v1/reports', { method: 'POST', body }, 'bad-token')).status).toBe(401);
			expect(logged).toEqual([]);
			expect((await call('/v1/reports', { method: 'POST', body })).status).toBe(204);
			expect(JSON.parse(logged[0]!)).toEqual({ otsoReport: true, app: 'lightphone', version: '0.3.2', report: 'IllegalArgumentException at Editor' });
			expect((await call('/v1/reports', { method: 'POST', body: '{}' })).status).toBe(400);
			expect((await call('/v1/reports')).status).toBe(405);
		} finally {
			console.error = original;
		}
	});

	test('refuses requests without a token the site accepts', async () => {
		expect((await call('/v1/drafts', {}, 'bad-token')).status).toBe(401);
		expect((await hub.fetch(new Request('https://hub.example.com/v1/drafts'), env)).status).toBe(401);
		expect((await call('/v1/drafts/not-an-id')).status).toBe(404);
		expect((await call('/elsewhere')).status).toBe(404);
	});

	test('a draft sent by one device is listed, readable as Markdown, and merged with another device\'s edits', async () => {
		let phone = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.type = 'note'; draft.title = 'Groceries'; draft.body = 'eggs'; draft.meta = { tags: ['home'] }; draft.modified = 1; });
		let tablet = Automerge.clone(await post(phone));
		phone = Automerge.change(phone, draft => Automerge.splice(draft, ['body'], 4, 0, ', milk'));
		tablet = Automerge.change(tablet, draft => Automerge.splice(draft, ['body'], 0, 0, 'Buy '));
		await post(phone);
		const merged = await post(tablet);
		expect(merged.body).toBe('Buy eggs, milk');
		await settle();

		const markdown = await (await call(`/v1/drafts/${ID.toLowerCase()}`)).text();
		expect(markdown).toBe('---\ntype: note\ntitle: "Groceries"\ntags: ["home"]\n---\n\nBuy eggs, milk\n');
		const list = await (await call('/v1/drafts')).json() as { drafts: { id: string; title: string }[] };
		expect(list.drafts.map(draft => draft.title)).toEqual(['Groceries']);
		expect((await call(`/v1/drafts/${ID}/history`).then(r => r.json()) as unknown[]).length).toBe(3);
	});

	test('live sync over WebSockets passes each device\'s changes to the others', async () => {
		let phone = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.title = 'Live'; draft.body = 'one'; });
		await post(phone);
		const room = rooms.get(ID) as unknown as DraftRoomObject;
		// The router answers 426 to a plain GET of the sync path; the object takes sockets directly.
		expect((await call(`/v1/drafts/${ID}/sync`)).status).toBe(426);
		const a = new FakeSocket(), b = new FakeSocket();
		room.accept(a); room.accept(b);
		let syncA = Automerge.initSyncState(), syncB = Automerge.initSyncState();
		let docA = Automerge.init<DraftDoc>(), docB = Automerge.init<DraftDoc>();
		const pump = async () => {
			for (let i = 0; i < 10; i++) {
				let busy = false;
				for (const m of a.take()) { [docA, syncA] = Automerge.receiveSyncMessage(docA, syncA, m as Uint8Array); busy = true; }
				for (const m of b.take()) { [docB, syncB] = Automerge.receiveSyncMessage(docB, syncB, m as Uint8Array); busy = true; }
				let m: Uint8Array | null;
				[syncA, m] = Automerge.generateSyncMessage(docA, syncA); if (m) { await room.webSocketMessage(a, m.buffer as ArrayBuffer); busy = true; }
				[syncB, m] = Automerge.generateSyncMessage(docB, syncB); if (m) { await room.webSocketMessage(b, m.buffer as ArrayBuffer); busy = true; }
				if (!busy) return;
			}
		};
		await pump();
		expect(docA.body).toBe('one');
		docA = Automerge.change(docA, draft => Automerge.splice(draft, ['body'], 3, 0, ' two'));
		await pump();
		expect(docB.body).toBe('one two');
		expect((a.attachment as { sync?: string }).sync).toBeTruthy();
	});

	test('presence: a device’s cursor goes to the other devices on the draft, and its leaving too', async () => {
		await post(Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.body = 'hello'; }));
		const room = rooms.get(ID) as unknown as DraftRoomObject;
		const a = new FakeSocket(), b = new FakeSocket();
		room.accept(a); room.accept(b);
		a.take(); b.take();
		await room.webSocketMessage(a, JSON.stringify({ type: 'presence', name: 'Light Phone', cursor: 'abc@1', index: 3, extra: 'dropped' }));
		const seen = b.take().filter(m => typeof m === 'string').map(m => JSON.parse(m as string));
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ type: 'presence', name: 'Light Phone', cursor: 'abc@1', index: 3 });
		expect(seen[0].extra).toBeUndefined();
		expect(a.take().filter(m => typeof m === 'string')).toEqual([]);
		// A device that joins later is told where the others are.
		const c = new FakeSocket();
		room.accept(c);
		expect(c.take().filter(m => typeof m === 'string').map(m => JSON.parse(m as string).name)).toEqual(['Light Phone']);
		await room.webSocketMessage(a, 'not json');
		await room.webSocketMessage(a, JSON.stringify({ type: 'other' }));
		expect(b.take().filter(m => typeof m === 'string')).toEqual([]);
		await room.webSocketClose(a);
		expect(b.take().filter(m => typeof m === 'string').map(m => JSON.parse(m as string))).toEqual([{ type: 'presence', peer: seen[0].peer, gone: true }]);
		// Leaving is told even when this object no longer holds the device's presence, as after hibernation.
		await room.webSocketClose(c);
		expect(b.take().filter(m => typeof m === 'string').map(m => JSON.parse(m as string))).toMatchObject([{ type: 'presence', gone: true }]);
	});

	test('commits a snapshot after a pause, moves the file on rename and removes it on delete', async () => {
		let doc = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.type = 'note'; draft.title = 'First'; draft.body = 'text'; });
		doc = await post(doc);
		const state = states.get(ID)!;
		expect(state.storage.alarm).toBeGreaterThan(Date.now() + 25_000);
		const room = rooms.get(ID) as unknown as DraftRoomObject;
		// Runs the alarm as if the pause had passed.
		const fire = async () => { if (state.storage.data.has('snapshotDue')) await state.storage.put('snapshotDue', Date.now() - 1); await room.alarm(); };
		await room.alarm();
		expect(store.files.size).toBe(0); // Not due yet.
		await fire();
		expect([...store.files.keys()]).toEqual(['drafts/first-abcdef12.md']);
		expect(state.storage.alarm).toBeNull();

		doc = Automerge.change(doc, draft => { draft.title = 'Second'; });
		doc = await post(doc);
		await fire();
		expect([...store.files.keys()]).toEqual(['drafts/second-abcdef12.md']);
		expect(store.files.get('drafts/second-abcdef12.md')!.content).toContain('title: "Second"');

		// An app still on direct GitHub sync wrote the file in between: the hub writes over it.
		store.files.set('drafts/second-abcdef12.md', { content: 'other', sha: 'elsewhere' });
		doc = Automerge.change(doc, draft => Automerge.splice(draft, ['body'], 4, 0, '!'));
		await post(doc);
		await fire();
		expect(store.files.get('drafts/second-abcdef12.md')!.content).toContain('text!');

		// An edit lands while GitHub is still answering: its snapshot stays scheduled.
		const write = store.write.bind(store);
		store.write = async (...args) => { store.write = write; await post(Automerge.change(doc, draft => Automerge.splice(draft, ['body'], 0, 0, '> '))); return write(...args); };
		doc = Automerge.change(doc, draft => { draft.title = 'Second'; draft.meta = { slug: 'x' }; });
		doc = await post(doc);
		await fire();
		expect(state.storage.data.has('snapshotDue')).toBe(true);
		await fire();
		expect(store.files.get('drafts/second-abcdef12.md')!.content).toContain('> text!');

		expect((await call(`/v1/drafts/${ID}`, { method: 'DELETE' })).status).toBe(204);
		await fire();
		expect(store.files.size).toBe(0);
		expect(store.commits).toEqual(['Save draft: First', 'Update draft: Second', 'Update draft: Second', 'Update draft: Second', 'Update draft: Second', 'Remove draft: Second']);
	});

	test('sends a missed index update again until the index takes it', async () => {
		let down = true;
		const real = env.DRAFT_INDEX;
		env.DRAFT_INDEX = { idFromName: name => name, get: id => ({ fetch: request => down ? Promise.resolve(new Response(null, { status: 503 })) : real.get(id).fetch(request) }) };
		await post(Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.title = 'Retry'; }));
		const state = states.get(ID)!;
		expect(state.storage.data.get('indexPending')).toBe(true);
		expect(state.storage.alarm).toBeLessThan(Date.now() + 31_000);
		down = false;
		await (rooms.get(ID) as unknown as DraftRoomObject).alarm();
		expect(state.storage.data.has('indexPending')).toBe(false);
		const list = await (await call('/v1/drafts')).json() as { drafts: { title: string }[] };
		expect(list.drafts.map(draft => draft.title)).toEqual(['Retry']);
	});

	test('tells devices listening for events when a draft changes', async () => {
		await call('/v1/drafts'); // makes the index
		const listener = new FakeSocket();
		(env.DRAFT_INDEX.get('index') as unknown as { ctx: FakeState }).ctx.acceptWebSocket(listener);
		await post(Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.title = 'Ping'; }));
		await settle();
		const event = JSON.parse(listener.sent.at(-1) as string);
		expect(event).toMatchObject({ type: 'changed', draft: { id: ID, title: 'Ping', deleted: false } });
	});

	test('a draft deleted with ?posted stays deleted when a device that opened it before hearing sends an edit', async () => {
		const doc = await post(Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.title = 'Posted'; draft.body = 'Hi'; }));
		expect((await call(`/v1/drafts/${ID}?posted=1`, { method: 'DELETE' })).status).toBe(204);
		// The other device brings it back, as the apps do when a draft deleted elsewhere was changed here.
		const stale = await post(Automerge.change(doc, draft => { Automerge.splice(draft, ['body'], 2, 0, '!'); draft.deleted = false; }));
		expect(stale.deleted).toBe(true);
		expect(stale.body).toBe('Hi!');
		await settle();
		const list = await (await call('/v1/drafts')).json() as { drafts: { deleted: boolean; posted?: number }[] };
		expect(list.drafts[0]).toMatchObject({ deleted: true });
		expect(list.drafts[0]!.posted).toBeGreaterThan(0);
	});

	test('index updates never overtake one another, and a listing that is out of date is put right', async () => {
		let doc = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.title = 'One'; draft.body = ''; draft.modified = 1; });
		const post = () => call(`/v1/drafts/${ID}`, { method: 'POST', body: Automerge.save(doc) as Uint8Array<ArrayBuffer> });
		const listed = async () => ((await (await call('/v1/drafts')).json()) as { drafts: { title: string; heads: string[] }[] }).drafts;
		expect(await listed()).toEqual([]);
		// The first update is slow to arrive; the second one is out before it does.
		const update = index.update.bind(index);
		let first = true;
		index.update = async draft => { if (first) { first = false; await Bun.sleep(30); } await update(draft); };
		const slow = post();
		await Bun.sleep(5);
		doc = Automerge.change(doc, draft => { draft.title = 'Two'; draft.modified = 2; });
		await Promise.all([slow, post()]);
		expect((await listed()).map(draft => draft.title)).toEqual(['Two']);

		// An index that has it wrong, as one written before this did, under other letters too.
		index.update = update;
		await update({ id: ID, type: 'note', title: 'Old', modified: 1, deleted: false, heads: ['old'] });
		await indexState.storage.put(`draft:${ID.toLowerCase()}`, { id: ID.toLowerCase(), type: 'note', title: 'Older', modified: 1, deleted: false, heads: [] });
		// The object sleeps and wakes, and a device sends what the hub has already.
		rooms.objects.clear();
		await post();
		expect((await listed()).map(draft => [draft.title, draft.heads])).toEqual([['Two', Automerge.getHeads(doc)]]);
	});
});
