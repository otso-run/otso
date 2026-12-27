/**
 * One draft's live document: an Automerge document that every device holding the draft syncs
 * with. The Durable Object in `worker.ts` wraps this with storage, WebSockets and alarms; the
 * logic lives here so it can be tested without Cloudflare.
 *
 * Wire protocol, per WebSocket: binary frames are Automerge sync messages, both ways
 * (`generateSyncMessage` / `receiveSyncMessage`, available in every Automerge binding). Text
 * frames are JSON notices from the hub, such as `{"type":"deleted"}`.
 */
import * as Automerge from '@automerge/automerge';
import { draftPath, toMarkdown, type DraftFields, type JSONValue } from './markdown';

export interface DraftDoc {
	id?: string | Automerge.ImmutableString;
	type?: string | Automerge.ImmutableString;
	title?: string | Automerge.ImmutableString;
	body?: string;
	meta?: Record<string, JSONValue>;
	created?: number;
	modified?: number;
	deleted?: boolean;
	/**
	 * When a device posted the draft, in milliseconds. A posted draft stays deleted: an edit from a device that
	 * hadn't heard yet (it opened the draft before the post reached it) can't bring it back as a draft.
	 */
	posted?: number;
}
export type Doc = Automerge.Doc<DraftDoc>;

/** Where a room keeps its document: a full save, plus small chunks appended since it. */
export interface RoomStorage {
	get(key: string): Promise<Uint8Array | undefined>;
	put(key: string, value: Uint8Array): Promise<void>;
	delete(keys: string[]): Promise<void>;
	list(prefix: string): Promise<string[]>;
}

/** What the index learns about a draft after each change. */
export interface DraftSummary { id: string; type: string; title: string; modified: number; deleted: boolean; posted?: number; heads: string[] }

export interface Peer { send(message: Uint8Array): void; sync: Automerge.SyncState }

const COMPACT_AFTER = 64;

/**
 * A string field as a JS string. Text fields read back as strings, but a scalar string (the
 * Android writer keeps id, type and every meta value as one) reads back as an Automerge
 * ImmutableString object.
 */
export function str(value: unknown): string {
	return value === undefined || value === null ? '' : String(value);
}

export function fields(doc: Doc, id: string): DraftFields {
	return {
		id: str(doc.id) || id,
		type: str(doc.type) || 'note',
		title: str(doc.title),
		body: str(doc.body),
		meta: (doc.meta ? JSON.parse(JSON.stringify(doc.meta)) : {}) as Record<string, JSONValue>
	};
}

export function summary(doc: Doc, id: string): DraftSummary {
	const draft = fields(doc, id);
	return {
		id: draft.id, type: draft.type, title: draft.title, modified: doc.modified ?? 0, deleted: doc.deleted === true,
		...(isPosted(doc) ? { posted: doc.posted } : {}), heads: Automerge.getHeads(doc)
	};
}

/** Whether a device posted the draft: then it stays deleted whatever any device sends. */
export function isPosted(doc: Doc): boolean { return typeof doc.posted === 'number' && doc.posted > 0; }

export function markdown(doc: Doc, id: string): string { return toMarkdown(fields(doc, id)); }
export function path(doc: Doc, id: string, folder: string): string { return draftPath(fields(doc, id), folder); }

export class DraftRoom {
	doc: Doc = Automerge.init<DraftDoc>();
	private chunks = 0;
	readonly peers = new Map<string, Peer>();

	constructor(readonly id: string, private readonly storage: RoomStorage, private readonly changed: (doc: Doc) => void | Promise<void> = () => {}) {}

	async load(): Promise<void> {
		const saved = await this.storage.get('doc');
		let doc = saved ? Automerge.load<DraftDoc>(saved) : Automerge.init<DraftDoc>();
		const keys = (await this.storage.list('chunk:')).sort();
		for (const key of keys) {
			const chunk = await this.storage.get(key);
			if (chunk) doc = Automerge.loadIncremental(doc, chunk);
		}
		this.doc = doc;
		this.chunks = keys.length;
	}

	get exists(): boolean { return Automerge.getHeads(this.doc).length > 0; }

	/** A device connects; `sync` is its saved state after the Durable Object woke from hibernation. */
	connect(peerId: string, send: (message: Uint8Array) => void, sync?: Uint8Array): void {
		const peer: Peer = { send, sync: sync ? Automerge.decodeSyncState(sync) : Automerge.initSyncState() };
		this.peers.set(peerId, peer);
		this.flush(peer);
	}

	disconnect(peerId: string): void { this.peers.delete(peerId); }

	/** A sync message from a device. Returns whether the document changed. */
	async receive(peerId: string, message: Uint8Array): Promise<boolean> {
		const peer = this.peers.get(peerId);
		if (!peer) throw new Error('Unknown peer');
		const before = Automerge.getHeads(this.doc);
		const [doc, sync] = Automerge.receiveSyncMessage(this.doc, peer.sync, message);
		this.doc = doc; peer.sync = sync;
		this.keepPostedDeleted();
		const changed = !sameHeads(before, Automerge.getHeads(this.doc));
		if (changed) await this.persist();
		// Answer the sender, and pass new changes on to everyone else.
		for (const other of [...this.peers.values()]) if (changed || other === peer) this.flush(other);
		if (changed) await this.changed(this.doc);
		return changed;
	}

	/**
	 * Changes from a device that isn't connected, such as a phone syncing in the background:
	 * any saved document or chunk of changes. Automerge ignores changes it already has.
	 */
	async merge(bytes: Uint8Array): Promise<boolean> {
		const before = Automerge.getHeads(this.doc);
		this.doc = Automerge.loadIncremental(this.doc, bytes);
		this.keepPostedDeleted();
		const changed = !sameHeads(before, Automerge.getHeads(this.doc));
		if (changed) {
			await this.persist();
			for (const peer of [...this.peers.values()]) this.flush(peer);
			await this.changed(this.doc);
		}
		return changed;
	}

	/**
	 * Marks the draft deleted for every device. The history stays, so it can be brought back. With `posted`, the
	 * draft was posted: it stays deleted even when a device that hadn't heard edits it afterwards.
	 */
	async remove(now = Date.now(), posted = false): Promise<boolean> {
		if (!this.exists) return false;
		const deleted = this.doc.deleted === true;
		if (deleted && (!posted || isPosted(this.doc))) return false;
		const message = posted ? 'Posted draft' : 'Delete draft';
		this.doc = Automerge.change(this.doc, { message, time: Math.floor(now / 1000) }, draft => {
			if (!deleted) draft.deleted = true;
			if (posted) draft.posted = now;
			draft.modified = now;
		});
		await this.persist();
		for (const peer of [...this.peers.values()]) this.flush(peer);
		await this.changed(this.doc);
		return true;
	}

	/**
	 * A posted draft that a device's change brought back (it was typing into the draft before it heard of the post) is
	 * deleted again. Its words stay in the history.
	 */
	private keepPostedDeleted(): void {
		if (!isPosted(this.doc) || this.doc.deleted === true) return;
		this.doc = Automerge.change(this.doc, { message: 'Keep posted draft deleted', time: Math.floor(Date.now() / 1000) }, draft => { draft.deleted = true; });
	}

	/** Every change, oldest first: when it was made and by which device, for a history screen. */
	history(): { hash: string; actor: string; time: number; message: string | null }[] {
		return Automerge.getHistory(this.doc).map(state => ({ hash: state.change.hash, actor: state.change.actor, time: state.change.time * 1000, message: state.change.message }));
	}

	/** The document as it stood at `heads`, such as one entry of `history`. */
	at(heads: string[]): Doc { return Automerge.view(this.doc, heads); }

	save(): Uint8Array { return Automerge.save(this.doc); }

	/** The peer's sync state, to keep with its WebSocket across hibernation. */
	syncState(peerId: string): Uint8Array | undefined {
		const peer = this.peers.get(peerId);
		return peer ? Automerge.encodeSyncState(peer.sync) : undefined;
	}

	private flush(peer: Peer): void {
		const [sync, message] = Automerge.generateSyncMessage(this.doc, peer.sync);
		peer.sync = sync;
		if (!message) return;
		try { peer.send(message); }
		catch {
			// Its socket is gone, and what was just sent with it. One dead device must not stop the change that is
			// being passed on; if the device does speak again, it starts over.
			for (const [id, other] of this.peers) if (other === peer) this.peers.delete(id);
		}
	}

	private async persist(): Promise<void> {
		const chunk = Automerge.saveIncremental(this.doc);
		if (this.chunks + 1 >= COMPACT_AFTER) {
			const old = await this.storage.list('chunk:');
			await this.storage.put('doc', Automerge.save(this.doc));
			if (old.length) await this.storage.delete(old);
			this.chunks = 0;
			return;
		}
		if (!chunk.length) return;
		this.chunks += 1;
		// Zero-padded and time-ordered, so chunks load in the order they were written.
		await this.storage.put(`chunk:${Date.now().toString().padStart(15, '0')}:${String(this.chunks).padStart(4, '0')}`, chunk);
	}
}

function sameHeads(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every(head => b.includes(head));
}
