/**
 * A drafts hub in memory, built from the hub's own DraftRoom (the same merge and sync code the
 * Durable Object runs), and a vault in memory. Devices made with `device()` share the hub.
 */
import * as Automerge from '@automerge/automerge';
import { DraftRoom, type RoomStorage } from '@otso/drafts-hub';
import { summary } from '../../otso-drafts-hub/src/room';
import { SyncEngine, type DocStore, type EngineOptions, type EngineState, type Notes } from '../src/engine';
import { HubClient, type Http, type Socket } from '../src/hub';

function memory(): RoomStorage {
	const data = new Map<string, Uint8Array>();
	return {
		get: async key => data.get(key),
		put: async (key, value) => { data.set(key, value); },
		delete: async keys => { for (const key of keys) data.delete(key); },
		list: async prefix => [...data.keys()].filter(key => key.startsWith(prefix))
	};
}

/** A socket pair end that delivers to the other side on the next tick, as a network would. */
export class FakeSocket implements Socket {
	binaryType = 'blob';
	readyState = 0;
	private listeners: Record<string, ((event: { data: unknown }) => void)[]> = {};
	onSend: (data: Uint8Array | string) => void = () => {};
	onClose: () => void = () => {};
	send(data: Uint8Array | string) { if (this.readyState === 1) this.onSend(data); }
	close() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); this.onClose(); }
	addEventListener(type: string, listener: (event: { data: unknown }) => void) { (this.listeners[type] ??= []).push(listener); }
	emit(type: string, data?: unknown) { for (const listener of this.listeners[type] ?? []) listener({ data }); }
}

export class FakeHub {
	rooms = new Map<string, DraftRoom>();
	token = 'good';
	offline = false;
	requests: string[] = [];
	private peer = 0;
	private pending: Promise<unknown>[] = [];
	/** Sending a document fails, as when the connection drops after the hub's copy was read. */
	failPosts = false;

	room(id: string): DraftRoom {
		let room = this.rooms.get(id);
		if (!room) { room = new DraftRoom(id, memory()); this.rooms.set(id, room); }
		return room;
	}

	http: Http = async request => {
		if (this.offline) throw new Error('offline');
		if (this.failPosts && request.method === 'POST') throw new Error('offline');
		const url = new URL(request.url);
		this.requests.push(`${request.method} ${url.pathname}`);
		const respond = (status: number, body: Uint8Array | string = '') => ({
			status,
			text: typeof body === 'string' ? body : '',
			arrayBuffer: typeof body === 'string' ? new TextEncoder().encode(body).buffer as ArrayBuffer : body.slice().buffer as ArrayBuffer
		});
		if (request.headers.Authorization !== `Bearer ${this.token}`) return respond(401);
		const parts = url.pathname.split('/').filter(Boolean);
		if (parts.length === 2) {
			const drafts = [...this.rooms.entries()].filter(([, room]) => room.exists).map(([id, room]) => summary(room.doc, id));
			return respond(200, JSON.stringify({ drafts }));
		}
		const id = parts[2]!.toUpperCase();
		const room = this.room(id);
		if (request.method === 'GET') return room.exists ? respond(200, room.save()) : respond(404);
		if (request.method === 'POST') { await room.merge(new Uint8Array(request.body as ArrayBuffer)); return respond(200, room.save()); }
		if (request.method === 'DELETE') { if (!room.exists) return respond(404); await room.remove(Date.now(), url.searchParams.has('posted')); return respond(204); }
		return respond(405);
	};

	/** A live socket to one draft's room. Messages cross on the next tick. */
	socket = (url: string, protocols: string[]): Socket => {
		const socket = new FakeSocket();
		const id = url.split('/').slice(-2, -1)[0]!.toUpperCase();
		if (!protocols.includes('otso-drafts')) throw new Error('No subprotocol');
		const peer = `peer-${++this.peer}`;
		const room = this.room(id);
		const later = (work: () => unknown) => { const p = Promise.resolve().then(work); this.pending.push(p); };
		const others = () => [...this.sockets.entries()].filter(([other, info]) => other !== socket && info.id === id && other.readyState === 1);
		const relay = (text: string) => { for (const [other] of others()) later(() => other.readyState === 1 && other.emit('message', text)); };
		later(() => {
			socket.readyState = 1;
			room.connect(peer, message => later(() => socket.readyState === 1 && socket.emit('message', message.slice().buffer)));
			socket.emit('open');
			for (const [, info] of others()) if (info.presence) later(() => socket.emit('message', info.presence));
		});
		this.sockets.set(socket, { id, presence: '' });
		// Text frames are presence, as on the hub: tagged with the socket's peer and relayed.
		socket.onSend = data => later(() => {
			if (typeof data !== 'string') return room.receive(peer, data);
			const frame = JSON.stringify({ ...JSON.parse(data), peer });
			this.sockets.get(socket)!.presence = frame;
			relay(frame);
		});
		socket.onClose = () => {
			room.disconnect(peer);
			this.sockets.delete(socket);
			relay(JSON.stringify({ type: 'presence', peer, gone: true }));
		};
		return socket;
	};

	private sockets = new Map<FakeSocket, { id: string; presence: string }>();

	/** Waits until every message in flight has been delivered. */
	async settle(): Promise<void> {
		let quiet = 0;
		for (let round = 0; round < 200 && quiet < 5; round++) {
			const pending = this.pending.splice(0);
			await Promise.all(pending);
			await new Promise(resolve => setTimeout(resolve, 1));
			quiet = pending.length ? 0 : quiet + 1;
		}
	}
}

export class MemoryNotes implements Notes {
	files = new Map<string, string>();
	trashed: string[] = [];
	/** Called after a write, as Obsidian's modify event would be. */
	onWrite?: (path: string) => void;
	async list() { return [...this.files.keys()].filter(path => path.endsWith('.md')); }
	async read(path: string) { return this.files.get(path) ?? null; }
	async write(path: string, text: string) { this.files.set(path, text); this.onWrite?.(path); }
	async create(path: string, text: string) { this.files.set(path, text); this.onWrite?.(path); }
	async trash(path: string) { this.files.delete(path); this.trashed.push(path); }
	exists(path: string) { return this.files.has(path); }
	async setId(path: string, id: string) {
		const text = this.files.get(path) ?? '';
		this.files.set(path, text.startsWith('---\n') ? text.replace('---\n', `---\notso-id: "${id}"\n`) : `---\notso-id: "${id}"\n---\n${text}`);
	}
}

export class MemoryDocs implements DocStore {
	data = new Map<string, Uint8Array>();
	async load(id: string) { return this.data.get(id) ?? null; }
	async save(id: string, bytes: Uint8Array) { this.data.set(id, bytes); }
	async remove(id: string) { this.data.delete(id); }
}

let counter = 0;
/** Ids like the apps' uppercase UUIDs, predictable in tests. */
export const nextId = () => `${(++counter).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`.toUpperCase();

export function device(hub: FakeHub, folder = 'Drafts', token = 'good', extra: Partial<EngineOptions> = {}) {
	const notes = new MemoryNotes();
	const docs = new MemoryDocs();
	const state: EngineState = { paths: {}, synced: {} };
	const logs: string[] = [];
	const client = new HubClient('https://hub.example.com', () => token, hub.http, hub.socket);
	const engine = new SyncEngine({ folder, notes, docs, hub: client, state, saveState: () => {}, newId: nextId, log: (message, error) => logs.push(error ? `${message} ${error} ${(error as Error).stack}` : message), ...extra });
	return { notes, docs, state, engine, logs };
}

/** A draft written by another app straight to the hub, the way Android writes one. */
export async function appDraft(hub: FakeHub, id: string, fields: { type?: string; title?: string; body?: string; meta?: Record<string, unknown> }) {
	const doc = Automerge.change(Automerge.init<Record<string, unknown>>(), draft => {
		draft.id = new Automerge.ImmutableString(id);
		draft.type = new Automerge.ImmutableString(fields.type ?? 'note');
		draft.title = fields.title ?? '';
		draft.body = fields.body ?? '';
		draft.meta = fields.meta ?? {};
		draft.created = 1; draft.modified = 1;
	});
	await hub.room(id).merge(Automerge.save(doc));
	return doc;
}
