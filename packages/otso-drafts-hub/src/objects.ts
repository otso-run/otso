/**
 * The two Durable Objects: `DraftRoomObject`, one per draft, and `DraftIndexObject`, one for
 * the whole account, which lists every draft and tells connected devices when one changes.
 */
import { createGitHubStore } from '@otso/plugin-store-github';
import type { ContentStore } from '@otso/core';
import { workersSocketPair, upgraded, type NamespaceLike, type SocketLike, type SocketPairFactory, type StateLike } from './cloudflare';
import { DraftRoom, markdown, path, summary, type DraftSummary, type RoomStorage } from './room';
import { commitSnapshot, type Committed } from './snapshot';

export interface HubEnv {
	DRAFT_ROOMS: NamespaceLike;
	DRAFT_INDEX: NamespaceLike;
	/** The site whose tokens the hub accepts, such as https://example.com/. */
	ME: string;
	/** The IndieAuth token introspection endpoint that checks the apps' tokens. */
	INTROSPECTION_ENDPOINT: string;
	INTROSPECTION_TOKEN?: string;
	/** The scope a token needs. `create` by default, which every app sign-in asks for. */
	SCOPE?: string;
	/** `owner/name` of the repository that keeps the Markdown history. Leave out for no snapshots. */
	GITHUB_REPOSITORY?: string;
	GITHUB_BRANCH?: string;
	GITHUB_FOLDER?: string;
	GITHUB_TOKEN?: string;
	/** Seconds after the last edit before a snapshot is committed. 60 by default. */
	SNAPSHOT_AFTER?: string;
}

/** A snapshot is committed at least this often while someone keeps typing. */
const SNAPSHOT_AT_MOST = 10 * 60_000;
const RETRY_SNAPSHOT = 5 * 60_000;

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

function bytes(message: string | ArrayBuffer | Uint8Array): Uint8Array {
	return typeof message === 'string' ? new TextEncoder().encode(message) : message instanceof Uint8Array ? message : new Uint8Array(message);
}

const base64 = (data: Uint8Array) => btoa(Array.from(data, byte => String.fromCharCode(byte)).join(''));
const unbase64 = (text: string) => Uint8Array.from(atob(text), char => char.charCodeAt(0));

export function gitHubStore(env: HubEnv): ContentStore | undefined {
	const [owner, repo] = (env.GITHUB_REPOSITORY ?? '').split('/');
	if (!owner || !repo || !env.GITHUB_TOKEN) return undefined;
	return createGitHubStore({ owner, repo, branch: env.GITHUB_BRANCH || 'main', token: env.GITHUB_TOKEN, userAgent: 'otso-drafts-hub' });
}

interface PeerAttachment { peer: string; sync?: string }

export class DraftRoomObject {
	private room?: DraftRoom;
	private readonly ready: Promise<void>;

	constructor(private readonly ctx: StateLike, private readonly env: HubEnv,
		private readonly pair: SocketPairFactory = workersSocketPair,
		private readonly store: () => ContentStore | undefined = () => gitHubStore(env)) {
		this.ready = ctx.blockConcurrencyWhile(async () => {
			const id = await ctx.storage.get<string>('id');
			if (id) await this.open(id);
		});
	}

	private async open(id: string): Promise<DraftRoom> {
		if (this.room) return this.room;
		const storage = this.ctx.storage;
		const roomStorage: RoomStorage = {
			get: key => storage.get<Uint8Array>(key),
			put: (key, value) => storage.put(key, value),
			delete: async keys => { await storage.delete(keys); },
			list: async prefix => [...(await storage.list({ prefix })).keys()]
		};
		const room = new DraftRoom(id, roomStorage, () => this.changed());
		await room.load();
		// Devices still connected while the object hibernated.
		for (const socket of this.ctx.getWebSockets()) {
			const attachment = socket.deserializeAttachment() as PeerAttachment | null;
			if (attachment?.peer) room.connect(attachment.peer, message => socket.send(message), attachment.sync ? unbase64(attachment.sync) : undefined);
		}
		this.room = room;
		return room;
	}

	async fetch(request: Request): Promise<Response> {
		await this.ready;
		const id = request.headers.get('X-Draft-Id');
		if (!id) return new Response('Missing draft id', { status: 400 });
		if (!(await this.ctx.storage.get('id'))) await this.ctx.storage.put('id', id);
		const room = await this.open(id);
		const url = new URL(request.url);
		const action = url.pathname.split('/').pop();

		if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
			const { client, server } = this.pair();
			this.accept(server);
			return upgraded(client);
		}
		if (action === 'history' && request.method === 'GET') {
			const at = url.searchParams.get('at');
			if (at) {
				try { return new Response(markdown(room.at(at.split(',')), id), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } }); }
				catch { return new Response('Unknown version', { status: 404 }); }
			}
			return json(room.history());
		}
		if (request.method === 'GET' || request.method === 'HEAD') {
			if (!room.exists) return new Response('No such draft', { status: 404 });
			if ((request.headers.get('Accept') ?? '').includes('application/octet-stream')) {
				return new Response(room.save() as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'application/octet-stream' } });
			}
			return new Response(markdown(room.doc, id), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
		}
		if (request.method === 'POST') {
			const body = new Uint8Array(await request.arrayBuffer());
			if (!body.length) return new Response('Send Automerge changes', { status: 400 });
			try { await room.merge(body); } catch { return new Response('Not an Automerge document or change', { status: 400 }); }
			return new Response(room.save() as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'application/octet-stream' } });
		}
		if (request.method === 'DELETE') {
			if (!room.exists) return new Response(null, { status: 404 });
			await room.remove();
			return new Response(null, { status: 204 });
		}
		return new Response(null, { status: 405 });
	}

	/** Takes a device's WebSocket. Hibernation keeps it open while the object sleeps. */
	accept(socket: SocketLike): void {
		const peer = crypto.randomUUID();
		socket.serializeAttachment({ peer } satisfies PeerAttachment);
		this.ctx.acceptWebSocket(socket);
		this.room!.connect(peer, message => socket.send(message));
		this.remember(socket, peer);
	}

	async webSocketMessage(socket: SocketLike, message: string | ArrayBuffer): Promise<void> {
		await this.ready;
		const room = this.room;
		const attachment = socket.deserializeAttachment() as PeerAttachment | null;
		if (!room || !attachment?.peer) { socket.close(1011, 'Unknown draft'); return; }
		if (typeof message === 'string') return; // No text messages from devices yet.
		if (!room.peers.has(attachment.peer)) room.connect(attachment.peer, data => socket.send(data), attachment.sync ? unbase64(attachment.sync) : undefined);
		try { await room.receive(attachment.peer, bytes(message)); }
		catch { socket.close(1003, 'Not an Automerge sync message'); return; }
		this.remember(socket, attachment.peer);
	}

	async webSocketClose(socket: SocketLike): Promise<void> {
		const attachment = socket.deserializeAttachment() as PeerAttachment | null;
		if (attachment?.peer) this.room?.disconnect(attachment.peer);
	}

	async webSocketError(socket: SocketLike): Promise<void> { await this.webSocketClose(socket); }

	/** Keeps the peer's sync state with its socket, for after hibernation; attachments hold at most 2 KB. */
	private remember(socket: SocketLike, peer: string): void {
		const sync = this.room?.syncState(peer);
		const encoded = sync ? base64(sync) : undefined;
		socket.serializeAttachment(encoded && encoded.length < 1800 ? { peer, sync: encoded } : { peer });
	}

	private async changed(): Promise<void> {
		const room = this.room!;
		const draft = summary(room.doc, room.id);
		const index = this.env.DRAFT_INDEX.get(this.env.DRAFT_INDEX.idFromName('index'));
		const notify = index.fetch(new Request('https://index/update', { method: 'POST', body: JSON.stringify(draft) })).catch(() => undefined);
		this.ctx.waitUntil ? this.ctx.waitUntil(notify) : await notify;
		if (!this.store()) return;
		const now = Date.now();
		let pendingSince = await this.ctx.storage.get<number>('pendingSince');
		if (pendingSince === undefined) { pendingSince = now; await this.ctx.storage.put('pendingSince', now); }
		const after = Math.max(5, Number(this.env.SNAPSHOT_AFTER) || 60) * 1000;
		await this.ctx.storage.setAlarm(Math.min(now + after, pendingSince + SNAPSHOT_AT_MOST));
	}

	/** Commits the draft's Markdown to GitHub once edits have paused. */
	async alarm(): Promise<void> {
		await this.ready;
		const room = this.room, store = this.store();
		if (!room || !store) return;
		const committed = await this.ctx.storage.get<Committed>('committed');
		try {
			const next = await commitSnapshot(store, {
				path: path(room.doc, room.id, this.env.GITHUB_FOLDER ?? 'drafts'),
				markdown: markdown(room.doc, room.id),
				title: room.doc.title ?? '',
				deleted: room.doc.deleted === true
			}, committed);
			if (next) await this.ctx.storage.put('committed', next);
			else await this.ctx.storage.delete(['committed']);
			await this.ctx.storage.delete(['pendingSince']);
		} catch {
			await this.ctx.storage.setAlarm(Date.now() + RETRY_SNAPSHOT);
		}
	}
}

export class DraftIndexObject {
	constructor(private readonly ctx: StateLike, private readonly env: HubEnv, private readonly pair: SocketPairFactory = workersSocketPair) { void this.env; }

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
			const { client, server } = this.pair();
			this.ctx.acceptWebSocket(server);
			return upgraded(client);
		}
		if (url.pathname.endsWith('/update') && request.method === 'POST') {
			const draft = await request.json() as DraftSummary;
			await this.update(draft);
			return new Response(null, { status: 204 });
		}
		if (request.method === 'GET') {
			const since = Number(url.searchParams.get('since')) || 0;
			const drafts = [...(await this.ctx.storage.list<DraftSummary>({ prefix: 'draft:' })).values()]
				.filter(draft => draft.modified >= since)
				.sort((a, b) => b.modified - a.modified);
			return json({ drafts });
		}
		return new Response(null, { status: 405 });
	}

	async update(draft: DraftSummary): Promise<void> {
		if (!draft?.id) return;
		await this.ctx.storage.put(`draft:${draft.id}`, draft);
		const message = JSON.stringify({ type: 'changed', draft });
		for (const socket of this.ctx.getWebSockets()) {
			try { socket.send(message); } catch { /* A closed socket is dropped by the runtime. */ }
		}
	}

	async webSocketMessage(socket: SocketLike, message: string | ArrayBuffer): Promise<void> {
		if (message === 'ping') socket.send('pong');
	}

	async webSocketClose(): Promise<void> {}
}
