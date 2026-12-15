/**
 * The plugin's sync engine against the real drafts hub, bundled and run in workerd through
 * Miniflare: real HTTP routes, Durable Objects, and a live WebSocket that signs in with the
 * subprotocol the way Obsidian's browser WebSocket has to.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import * as Automerge from '@automerge/automerge';
import { SyncEngine, type EngineState } from '../src/engine';
import { HubClient, type Http, type Socket } from '../src/hub';
import { readNote } from '../src/note';
import { MemoryDocs, MemoryNotes } from './fakes';

let mf: Miniflare;

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [new URL('../../otso-drafts-hub/test/workerd-entry.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm',
		platform: 'neutral', conditions: ['workerd', 'worker', 'import'], mainFields: ['module', 'main'],
		loader: { '.wasm': 'binary' }, external: ['cloudflare:*'], logLevel: 'silent'
	});
	mf = new Miniflare({
		modules: true, script: bundle.outputFiles[0]!.text, compatibilityDate: '2026-08-01', compatibilityFlags: ['nodejs_compat'],
		durableObjects: { DRAFT_ROOMS: { className: 'DraftRoomObject', useSQLite: true }, DRAFT_INDEX: { className: 'DraftIndexObject', useSQLite: true } },
		bindings: { ME: 'https://example.com/', INTROSPECTION_ENDPOINT: 'https://example.com/auth/introspect' },
		outboundService: async (request: Request) => {
			const token = new URLSearchParams(await request.text()).get('token');
			return Response.json(token === 'good' ? { active: true, me: 'https://example.com/', scope: 'create' } : { active: false });
		}
	});
}, 60_000);

afterAll(async () => { await mf?.dispose(); });

const http: Http = async request => {
	const response = await mf.dispatchFetch(request.url, { method: request.method, headers: request.headers, body: request.body as never });
	const bytes = await response.arrayBuffer();
	return { status: response.status, arrayBuffer: bytes, text: new TextDecoder().decode(bytes) };
};

/** A Socket over Miniflare's WebSocket, opened the way a browser would: token in the subprotocol, no header. */
const sockets = (url: string, protocols: string[]): Socket => {
	const listeners: Record<string, ((event: { data: unknown }) => void)[]> = {};
	const emit = (type: string, data?: unknown) => { for (const listener of listeners[type] ?? []) listener({ data }); };
	type MiniSocket = { send(data: unknown): void; close(): void; accept(): void; addEventListener(type: string, listener: (event: { data: unknown }) => void): void };
	let ws: MiniSocket | null = null;
	const socket: Socket = {
		binaryType: 'arraybuffer', readyState: 0,
		send: data => ws?.send(data),
		close: () => { ws?.close(); socket.readyState = 3; emit('close'); },
		addEventListener: (type: string, listener: (event: { data: unknown }) => void) => { (listeners[type] ??= []).push(listener); }
	} as Socket;
	void mf.dispatchFetch(url.replace(/^ws/, 'http'), { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': protocols.join(', ') } }).then(response => {
		if (response.status !== 101 || response.headers.get('Sec-WebSocket-Protocol') !== 'otso-drafts') { emit('error'); return; }
		const opened = response.webSocket as unknown as MiniSocket;
		ws = opened;
		opened.accept();
		opened.addEventListener('message', event => emit('message', event.data));
		opened.addEventListener('close', () => emit('close'));
		socket.readyState = 1;
		emit('open');
	});
	return socket;
};

function vault(token = 'good') {
	const notes = new MemoryNotes();
	const state: EngineState = { paths: {}, synced: {} };
	let n = 0;
	const engine = new SyncEngine({
		folder: 'Drafts', notes, docs: new MemoryDocs(), state, saveState: () => {},
		hub: new HubClient('https://hub.example.com', () => token, http, sockets),
		newId: () => `${(0xa0 + ++n).toString(16)}000000-0000-4000-8000-000000000000`.toUpperCase().slice(0, 36)
	});
	return { notes, engine, state };
}

const wait = async (check: () => boolean, ms = 5000) => {
	const until = Date.now() + ms;
	while (!check()) { if (Date.now() > until) throw new Error('Timed out'); await new Promise(resolve => setTimeout(resolve, 20)); }
};

describe('against the hub in workerd', () => {
	test('a note goes to the hub, reaches a second vault, and live edits flow both ways', async () => {
		const a = vault(), b = vault();
		a.notes.files.set('Drafts/hello.md', '---\ntitle: Hello\ntags: [otso]\n---\nFirst words.\n');
		await a.engine.noteChanged('Drafts/hello.md');
		const id = Object.keys(a.state.paths)[0]!;

		const markdown = await (await mf.dispatchFetch(`https://hub.example.com/v1/drafts/${id}`, { headers: { Authorization: 'Bearer good' } })).text();
		expect(markdown).toContain('title: "Hello"\ntags: ["otso"]');
		expect(markdown).toContain('First words.');

		await b.engine.syncAll();
		const path = b.state.paths[id]!;
		expect(path).toBe(`Drafts/hello-${id.slice(0, 8).toLowerCase()}.md`);
		expect(readNote(b.notes.files.get(path)!).fields.body).toBe('First words.');

		await a.engine.openLive('Drafts/hello.md');
		await b.engine.openLive(path);
		await wait(() => a.engine.isLive('Drafts/hello.md') && b.engine.isLive(path));

		b.notes.files.set(path, b.notes.files.get(path)!.replace('First words.', 'First words, and more.'));
		await b.engine.noteChanged(path);
		await wait(() => readNote(a.notes.files.get('Drafts/hello.md')!).fields.body === 'First words, and more.');

		a.notes.files.set('Drafts/hello.md', a.notes.files.get('Drafts/hello.md')!.replace('First', 'The first'));
		await a.engine.noteChanged('Drafts/hello.md');
		await wait(() => readNote(b.notes.files.get(path)!).fields.body === 'The first words, and more.');

		a.engine.closeLive(); b.engine.closeLive();
	}, 30_000);

	test('a draft another app wrote with scalar strings comes in as a note', async () => {
		const id = 'B0B0B0B0-0000-4000-8000-000000000000';
		const doc = Automerge.change(Automerge.init<Record<string, unknown>>(), draft => {
			draft.id = new Automerge.ImmutableString(id); draft.type = new Automerge.ImmutableString('bookmark');
			draft.title = 'A link'; draft.body = 'Worth reading';
			draft.meta = { target: new Automerge.ImmutableString('https://example.org/'), tags: [new Automerge.ImmutableString('reading')] };
			draft.created = 1; draft.modified = 1;
		});
		const posted = await mf.dispatchFetch(`https://hub.example.com/v1/drafts/${id}`, { method: 'POST', headers: { Authorization: 'Bearer good' }, body: Automerge.save(doc) as Uint8Array<ArrayBuffer> });
		expect(posted.status).toBe(200);
		const c = vault();
		await c.engine.syncAll();
		const note = readNote(c.notes.files.get(c.state.paths[id]!)!);
		expect(note.fields).toEqual({ type: 'bookmark', title: 'A link', body: 'Worth reading', meta: { target: 'https://example.org/', tags: ['reading'] } });
	}, 30_000);
});
