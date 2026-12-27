/**
 * The two Durable Objects: `DraftRoomObject`, one per draft, and `DraftIndexObject`, one for
 * the whole account, which lists every draft and tells connected devices when one changes.
 */
import { createGitHubStore } from '@otso/plugin-store-github';
import type { ContentStore } from '@otso/core';
import { workersSocketPair, upgraded, type NamespaceLike, type SocketLike, type SocketPairFactory, type StateLike } from './cloudflare';
import { DraftRoom, markdown, path, str, summary, type DraftSummary, type RoomStorage } from './room';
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
const RETRY_INDEX = 30_000;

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

/** Where a device is in the draft, as it last said: relayed to the draft's other sockets, never stored. */
export interface Presence { type: 'presence'; peer: string; name?: string; cursor?: string; index?: number; gone?: true }

/** A device's presence message, cleaned up, or null when the text isn't one. */
export function presence(peer: string, text: string): Presence | null {
	if (text.length > 1024) return null;
	let parsed: unknown;
	try { parsed = JSON.parse(text); } catch { return null; }
	if (!parsed || typeof parsed !== 'object' || (parsed as { type?: unknown }).type !== 'presence') return null;
	const { name, cursor, index } = parsed as { name?: unknown; cursor?: unknown; index?: unknown };
	return {
		type: 'presence', peer,
		...(typeof name === 'string' && name ? { name: name.slice(0, 60) } : {}),
		...(typeof cursor === 'string' && cursor ? { cursor: cursor.slice(0, 200) } : {}),
		...(typeof index === 'number' && Number.isInteger(index) && index >= 0 ? { index } : {}),
	};
}

export class DraftRoomObject {
	private room?: DraftRoom;
	/** Each open socket's last presence, so a device that joins sees where the others are. */
	private readonly presences = new Map<string, string>();
	private readonly ready: Promise<void>;
	/** Counts changes since the object woke, to tell whether the index was told about the newest. */
	private changes = 0;
	private publishing?: Promise<boolean>;
	/** The index was told how the draft stands since the object woke. */
	private told = false;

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
				await this.tell();
				return new Response(room.save() as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'application/octet-stream' } });
			}
			return new Response(markdown(room.doc, id), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
		}
		if (request.method === 'POST') {
			const body = new Uint8Array(await request.arrayBuffer());
			if (!body.length) return new Response('Send Automerge changes', { status: 400 });
			try { await room.merge(body); } catch { return new Response('Not an Automerge document or change', { status: 400 }); }
			await this.tell();
			return new Response(room.save() as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'application/octet-stream' } });
		}
		if (request.method === 'DELETE') {
			if (!room.exists) return new Response(null, { status: 404 });
			await room.remove(Date.now(), url.searchParams.has('posted'));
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
		for (const message of this.presences.values()) { try { socket.send(message); } catch { /* closed */ } }
	}

	/** Sends a presence message to every other socket on this draft. */
	private relay(from: SocketLike | null, message: string): void {
		for (const socket of this.ctx.getWebSockets()) {
			if (socket === from) continue;
			try { socket.send(message); } catch { /* A closed socket is dropped by the runtime. */ }
		}
	}

	async webSocketMessage(socket: SocketLike, message: string | ArrayBuffer): Promise<void> {
		await this.ready;
		const room = this.room;
		const attachment = socket.deserializeAttachment() as PeerAttachment | null;
		if (!room || !attachment?.peer) { socket.close(1011, 'Unknown draft'); return; }
		if (typeof message === 'string') {
			// Text frames carry where a device's cursor is, for the others to show; nothing else is accepted.
			const update = presence(attachment.peer, message);
			if (!update) return;
			const encoded = JSON.stringify(update);
			this.presences.set(attachment.peer, encoded);
			this.relay(socket, encoded);
			return;
		}
		if (!room.peers.has(attachment.peer)) room.connect(attachment.peer, data => socket.send(data), attachment.sync ? unbase64(attachment.sync) : undefined);
		try { await room.receive(attachment.peer, bytes(message)); }
		catch { socket.close(1003, 'Not an Automerge sync message'); return; }
		this.remember(socket, attachment.peer);
	}

	async webSocketClose(socket: SocketLike): Promise<void> {
		const attachment = socket.deserializeAttachment() as PeerAttachment | null;
		if (attachment?.peer) {
			this.room?.disconnect(attachment.peer);
			// Sent even when this object holds no presence for the peer: after hibernation the map is empty, but the
			// other devices may still show its cursor. A device that never sent one ignores the unknown peer.
			this.presences.delete(attachment.peer);
			this.relay(socket, JSON.stringify({ type: 'presence', peer: attachment.peer, gone: true } satisfies Presence));
		}
	}

	async webSocketError(socket: SocketLike): Promise<void> { await this.webSocketClose(socket); }

	/** Keeps the peer's sync state with its socket, for after hibernation; attachments hold at most 2 KB. */
	private remember(socket: SocketLike, peer: string): void {
		const sync = this.room?.syncState(peer);
		const encoded = sync ? base64(sync) : undefined;
		socket.serializeAttachment(encoded && encoded.length < 1800 ? { peer, sync: encoded } : { peer });
	}

	private async changed(): Promise<void> {
		// Kept until the index says it has the change, so a missed update is sent again.
		this.changes++;
		await this.ctx.storage.put('indexPending', true);
		// Counts changes, so a snapshot that finishes after a newer change doesn't clear that change's snapshot.
		await this.ctx.storage.put('generation', ((await this.ctx.storage.get<number>('generation')) ?? 0) + 1);
		await this.publish();
		if (this.store()) {
			const now = Date.now();
			let pendingSince = await this.ctx.storage.get<number>('pendingSince');
			if (pendingSince === undefined) { pendingSince = now; await this.ctx.storage.put('pendingSince', now); }
			const after = Math.max(5, Number(this.env.SNAPSHOT_AFTER) || 60) * 1000;
			await this.ctx.storage.put('snapshotDue', Math.min(now + after, pendingSince + SNAPSHOT_AT_MOST));
		}
		await this.schedule();
	}

	/**
	 * A device asked for the whole draft because the index lists it differently from what the device has. If nothing
	 * changed, it may be the index that is out of date, and every device would ask again on every sync: so the first
	 * time after the object wakes, the index hears how the draft stands. It ignores what it already knows.
	 */
	private async tell(): Promise<void> {
		if (this.told || !this.room?.exists) return;
		await this.ctx.storage.put('indexPending', true);
		if (!(await this.publish())) await this.schedule();
	}

	/**
	 * Tells the index about the draft as it stands. True once the index has it. One update is out at a time: two at once
	 * can arrive in either order, and the older one arriving last would stay in the index.
	 */
	private publish(): Promise<boolean> {
		return this.publishing ??= this.publishLatest().finally(() => { this.publishing = undefined; });
	}

	private async publishLatest(): Promise<boolean> {
		while (this.room && (await this.ctx.storage.get('indexPending'))) {
			const changes = this.changes;
			try {
				const index = this.env.DRAFT_INDEX.get(this.env.DRAFT_INDEX.idFromName('index'));
				// Listed under the id devices ask for it by, whatever the document says.
				const listed = { ...summary(this.room.doc, this.room.id), id: this.room.id };
				const response = await index.fetch(new Request('https://index/update', { method: 'POST', body: JSON.stringify(listed) }));
				if (!response.ok) return false;
			} catch { return false; }
			this.told = true;
			// Changed again meanwhile: the index hears of that next.
			if (changes === this.changes) await this.ctx.storage.delete(['indexPending']);
		}
		return true;
	}

	/** One alarm covers both jobs: the next index retry and the next snapshot, whichever comes first. */
	private async schedule(): Promise<void> {
		const times = [
			(await this.ctx.storage.get('indexPending')) ? Date.now() + RETRY_INDEX : undefined,
			await this.ctx.storage.get<number>('snapshotDue')
		].filter((time): time is number => typeof time === 'number');
		if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
		else await this.ctx.storage.deleteAlarm();
	}

	/** Retries a missed index update, and commits the draft's Markdown to GitHub once edits have paused. */
	async alarm(): Promise<void> {
		await this.ready;
		const room = this.room;
		if (!room) return;
		await this.publish();
		const due = await this.ctx.storage.get<number>('snapshotDue');
		const store = this.store();
		if (due !== undefined && !store) await this.ctx.storage.delete(['snapshotDue', 'pendingSince']);
		else if (due !== undefined && store && due <= Date.now()) {
			const committed = await this.ctx.storage.get<Committed>('committed');
			const generation = await this.ctx.storage.get<number>('generation');
			try {
				const next = await commitSnapshot(store, {
					path: path(room.doc, room.id, this.env.GITHUB_FOLDER ?? 'drafts'),
					markdown: markdown(room.doc, room.id),
					title: str(room.doc.title),
					deleted: room.doc.deleted === true
				}, committed);
				if (next) await this.ctx.storage.put('committed', next);
				else await this.ctx.storage.delete(['committed']);
				// Edits that arrived while GitHub answered keep their own snapshot.
				if ((await this.ctx.storage.get<number>('generation')) === generation) await this.ctx.storage.delete(['pendingSince', 'snapshotDue']);
			} catch {
				await this.ctx.storage.put('snapshotDue', Date.now() + RETRY_SNAPSHOT);
			}
		}
		await this.schedule();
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
		const key = `draft:${draft.id}`;
		const listed = await this.ctx.storage.list<DraftSummary>({ prefix: 'draft:' });
		// The same draft under its id in other letters, from an earlier version of the hub.
		const doubles = [...listed.keys()].filter(other => other !== key && other.toUpperCase() === key.toUpperCase());
		if (doubles.length) await this.ctx.storage.delete(doubles);
		else if (JSON.stringify(listed.get(key)) === JSON.stringify(draft)) return;
		await this.ctx.storage.put(key, draft);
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
