/**
 * Keeps the notes in the drafts folder and the hub's drafts the same, both ways.
 *
 * Each draft has an Automerge document on this device. A note edit becomes the smallest change
 * to that document (`applyFields`); the document goes to the hub, which merges it with every
 * other device's; the merged document is written back to the note only where it says something
 * the note doesn't. Nothing here knows about Obsidian: the vault, the saved documents and the
 * hub come in as interfaces, so the whole loop runs in tests.
 *
 * Before any remote change is written to a note, the note's current text (the open editor's,
 * in Obsidian) is applied to the document first, so typing that hasn't been picked up yet is
 * merged, never overwritten.
 */
import * as Automerge from '@automerge/automerge';
import { applyFields, empty, heads, isPosted, load, mergeBytes, readDoc, sameHeads, save, type Doc } from './doc';
import { HubError, messageBytes, type DraftSummary, type HubClient, type Socket } from './hub';
import { freeName, namesIn, noteName } from './name';
import { ID_KEY, keepEdges, readNote, sameFields, updateNote, type NoteDraft } from './note';
import { bodyToNote, codePoints, mapOffset, noteToBody, parsePresence, peerColor, presenceFrame, utf16Offset, type Presence, type RemoteCursor } from './presence';

/** The notes in the drafts folder. */
export interface Notes {
	/** Every Markdown note in the folder, media folders left out. */
	list(): Promise<string[]>;
	/** The note's text as the person sees it: the open editor's text when it is open. */
	read(path: string): Promise<string | null>;
	/** Replaces a note's text. In Obsidian, an open editor gets only the part that changed. */
	write(path: string, text: string): Promise<void>;
	create(path: string, text: string): Promise<void>;
	/** Moves a note to the trash, so nothing removed by another device is lost for good. */
	trash(path: string): Promise<void>;
	exists(path: string): boolean;
	/** Adds the draft's id to a note that doesn't carry one, leaving its other properties alone. */
	setId(path: string, id: string): Promise<void>;
}

/** Where each draft's Automerge document is kept on this device. */
export interface DocStore {
	load(id: string): Promise<Uint8Array | null>;
	save(id: string, bytes: Uint8Array): Promise<void>;
	remove(id: string): Promise<void>;
}

/** What the engine remembers between runs: which note each draft is, and what the hub last had. */
export interface EngineState {
	paths: Record<string, string>;
	/** The heads of each draft as the hub last had it. */
	synced: Record<string, string[]>;
	/** Drafts posted here whose note is leaving the folder: the hub hears they were posted, not just deleted. */
	posted?: Record<string, true>;
	/** The file name Otso gave each draft's note. A note called anything else was named by the person. */
	names?: Record<string, string>;
}

export interface EngineOptions {
	folder: string;
	notes: Notes;
	docs: DocStore;
	hub: HubClient;
	state: EngineState;
	saveState: (state: EngineState) => Promise<void> | void;
	newId?: () => string;
	now?: () => number;
	log?: (message: string, error?: unknown) => void;
	/** The name shown beside this device's caret on the others. */
	deviceName?: () => string;
	/** The other devices' carets in a live note changed; an empty list clears them. */
	onCursors?: (path: string, cursors: RemoteCursor[]) => void;
}

const SHORT_ID = /-([0-9a-f]{8})\.md$/i;

/**
 * One draft open for live editing: its socket, Automerge sync state, the other devices on it and
 * this device's caret (an offset in the note), with the presence frame last sent for it.
 */
interface Live { socket: Socket; sync: Automerge.SyncState; open: boolean; peers: Map<string, Presence>; caret: number | null; sent: string }

export class SyncEngine {
	private readonly docs = new Map<string, Doc>();
	private readonly locks = new Map<string, Promise<unknown>>();
	private readonly live = new Map<string, Live>();
	readonly folder: string;

	constructor(private readonly options: EngineOptions) {
		this.folder = options.folder.replace(/^\/+|\/+$/g, '');
	}

	get state(): EngineState { return this.options.state; }
	private now(): number { return (this.options.now ?? Date.now)(); }
	private newId(): string { return (this.options.newId ?? (() => crypto.randomUUID()))().toUpperCase(); }

	/** Whether a path is a draft note: Markdown inside the folder, outside its media folder. */
	inFolder(path: string): boolean {
		if (!path.endsWith('.md')) return false;
		const prefix = this.folder ? this.folder + '/' : '';
		return path.startsWith(prefix) && !path.slice(prefix.length).split('/').includes('media');
	}

	idForPath(path: string): string | undefined {
		return Object.entries(this.state.paths).find(([, value]) => value === path)?.[0];
	}

	/** Runs one draft's work after the work already queued for it, so edits never interleave. */
	private lock<T>(id: string, work: () => Promise<T>): Promise<T> {
		const previous = this.locks.get(id) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(work);
		this.locks.set(id, next);
		return next.finally(() => { if (this.locks.get(id) === next) this.locks.delete(id); });
	}

	/** Runs `work` on a draft's note with no sync of that draft in between, so a rename can't cross one. */
	exclusive<T>(id: string, work: () => Promise<T>): Promise<T> { return this.lock(id, work); }

	private async doc(id: string): Promise<Doc> {
		const cached = this.docs.get(id);
		if (cached) return cached;
		const bytes = await this.options.docs.load(id);
		const doc = bytes ? load(bytes) : empty();
		this.docs.set(id, doc);
		return doc;
	}

	private async keep(id: string, doc: Doc): Promise<void> {
		this.docs.set(id, doc);
		await this.options.docs.save(id, save(doc));
	}

	private async remember(change: (state: EngineState) => void): Promise<void> {
		change(this.state);
		await this.options.saveState(this.state);
	}

	private async forget(id: string): Promise<void> {
		this.docs.delete(id);
		this.closeLive(id);
		await this.options.docs.remove(id);
		await this.remember(state => { delete state.paths[id]; delete state.synced[id]; if (state.posted) delete state.posted[id]; if (state.names) delete state.names[id]; });
	}

	/**
	 * The note at `path` was posted, and is about to leave the folder or go to the trash. The draft is
	 * then deleted as posted, so a device that opens it before it hears can't make it a draft again.
	 */
	async notePosted(path: string): Promise<void> {
		const id = this.idForPath(path);
		if (id) await this.remember(state => { state.posted = { ...state.posted, [id]: true }; });
	}

	/** The id a note belongs to, from its front matter, or what this device remembers about its path. */
	private identify(path: string, note: NoteDraft): string | undefined {
		return note.id ?? this.idForPath(path);
	}

	/**
	 * Applies a note's text to its draft's document. A note in the folder that isn't a draft yet
	 * becomes one: it gets an id, written into its front matter. Returns the draft's id and
	 * whether the document changed.
	 */
	private async absorb(path: string, text: string, known?: string): Promise<{ id: string; changed: boolean }> {
		const note = readNote(text);
		let id = known ?? this.identify(path, note);
		let fresh = false;
		if (!id) { id = this.newId(); fresh = true; }
		if (this.state.paths[id] !== path) {
			const other = this.state.paths[id];
			// The same id in two notes (a duplicated note): the copy becomes a draft of its own.
			if (other && other !== path && this.options.notes.exists(other) && !known) { id = this.newId(); fresh = true; }
			await this.remember(state => { state.paths[id!] = path; });
		}
		if (fresh || note.id !== id) await this.options.notes.setId(path, id);
		const before = await this.doc(id);
		const fields = { ...note.fields, body: keepEdges(readDoc(before, id).body, note.fields.body) };
		const after = applyFields(before, id, fields, this.now());
		if (after === before) return { id, changed: false };
		await this.keep(id, after);
		return { id, changed: true };
	}

	/** A note in the folder changed, or was created. */
	async noteChanged(path: string): Promise<void> {
		if (!this.inFolder(path)) return;
		const text = await this.options.notes.read(path);
		if (text === null) return;
		const id = readNote(text).id ?? this.idForPath(path);
		const work = async () => {
			const current = await this.options.notes.read(path);
			if (current === null) return;
			const { id, changed } = await this.absorb(path, current);
			if (changed) await this.send(id);
		};
		// A note without an id yet is held by its path, so two quick edits can't make two drafts.
		await this.lock(id ?? `path:${path}`, work);
	}

	/** A note was renamed or moved. Out of the folder, it is no longer a draft (it was published, say). */
	async noteRenamed(from: string, to: string): Promise<void> {
		const id = this.idForPath(from);
		if (!id) { if (this.inFolder(to)) await this.noteChanged(to); return; }
		if (this.inFolder(to)) { await this.remember(state => { state.paths[id] = to; }); return; }
		await this.lock(id, () => this.removeDraft(id));
	}

	/** A note in the folder was deleted: the draft is deleted on every device. */
	async noteDeleted(path: string): Promise<void> {
		const id = this.idForPath(path);
		if (id) await this.lock(id, () => this.removeDraft(id));
	}

	private async removeDraft(id: string): Promise<void> {
		try {
			await this.options.hub.remove(id, this.state.posted?.[id] === true);
		} catch (error) {
			this.options.log?.('Couldn’t delete the draft on the hub; it will be deleted on the next sync.', error);
			await this.remember(state => { state.paths[id] = ''; });
			return;
		}
		await this.forget(id);
	}

	/** Sends a draft's changes: over its live socket when it is open, otherwise as a whole document. */
	private async send(id: string): Promise<void> {
		const live = this.live.get(id);
		if (live?.open) { this.flushLive(id, live); await this.sendPresence(id, live); await this.showCursors(id, live); return; }
		try {
			await this.push(id);
		} catch (error) {
			if (error instanceof HubError && error.status === 401) throw error;
			this.options.log?.('Couldn’t reach the drafts hub; the change is kept and sent on the next sync.', error);
		}
	}

	/** Posts the document and takes in the hub's merged answer. */
	private async push(id: string): Promise<void> {
		// Typing that happened while a request was out is taken in before the hub's answer,
		// whose changes it doesn't have, so reflecting the answer can't overwrite it; it is
		// then sent too (a few rounds at most; anything left goes with the next change).
		for (let round = 0; round < 3; round++) {
			const response = await this.options.hub.post(id, save(await this.doc(id)));
			const path = this.state.paths[id];
			const text = path ? await this.options.notes.read(path) : null;
			const typed = path && text !== null ? (await this.absorb(path, text, id)).changed : false;
			const merged = mergeBytes(await this.doc(id), response);
			await this.keep(id, merged);
			await this.remember(state => { state.synced[id] = heads(merged); });
			await this.reflect(id);
			if (!typed) break;
		}
	}

	/** Fetches the hub's copy and merges it, after taking in the note's current text. */
	private async pull(id: string): Promise<void> {
		const remote = await this.options.hub.get(id);
		if (!remote) return;
		const path = this.state.paths[id];
		const text = path ? await this.options.notes.read(path) : null;
		if (path && text !== null) await this.absorb(path, text, id);
		const local = await this.doc(id);
		const remoteDoc = load(remote);
		const merged = mergeBytes(local, remote);
		await this.keep(id, merged);
		await this.remember(state => { state.synced[id] = heads(remoteDoc); });
		if (remoteDoc.deleted === true) { await this.remoteDeleted(id, remoteDoc, merged); return; }
		if (!sameHeads(heads(merged), heads(remoteDoc))) await this.push(id);
		else await this.reflect(id);
	}

	/**
	 * Another device deleted the draft. The note goes to the trash, unless it has changes the
	 * hub never saw: then it stays, and the draft comes back for everyone with those changes.
	 * A posted draft never comes back: those changes go to the hub, which keeps them in the
	 * draft's history, and the note goes to the trash all the same.
	 */
	private async remoteDeleted(id: string, remote: Doc, merged: Doc): Promise<void> {
		const posted = isPosted(remote) || isPosted(merged);
		if (posted && !sameHeads(heads(merged), heads(remote))) {
			try { await this.options.hub.post(id, save(merged)); }
			catch (error) {
				if (error instanceof HubError && error.status === 401) throw error;
				// The note and its document stay until the hub has those changes: the next sync tries again.
				this.options.log?.('Couldn’t reach the drafts hub; the posted draft goes once its last changes are sent.', error);
				return;
			}
		}
		if (posted || sameHeads(heads(merged), heads(remote))) {
			const path = this.state.paths[id];
			if (path && this.options.notes.exists(path)) await this.options.notes.trash(path);
			await this.forget(id);
			return;
		}
		const revived = Automerge.change(merged, { message: 'Keep draft edited in Obsidian', time: Math.floor(this.now() / 1000) }, draft => { draft.deleted = false; draft.modified = this.now(); });
		await this.keep(id, revived);
		await this.push(id);
	}

	/** Writes the document to its note where they differ, creating the note if there is none. */
	private async reflect(id: string): Promise<void> {
		const doc = await this.doc(id);
		const fields = readDoc(doc, id);
		const path = this.state.paths[id];
		const current = path ? await this.options.notes.read(path) : null;
		if (path && current !== null) {
			if (!sameFields(readNote(current).fields, fields) || readNote(current).id !== id) {
				const next = updateNote(current, fields);
				// The editor keeps the caret on its character, so the caret this device sends does too.
				const live = this.live.get(id);
				if (live && live.caret !== null) live.caret = mapOffset(current, next, live.caret);
				await this.options.notes.write(path, next);
			}
			return;
		}
		const name = freeName(noteName(fields), namesIn(this.folder, await this.options.notes.list()));
		const target = (this.folder ? this.folder + '/' : '') + `${name}.md`;
		await this.options.notes.create(target, updateNote(null, fields));
		await this.remember(state => { state.paths[id] = target; state.names = { ...state.names, [id]: name }; });
	}

	/**
	 * A full sync: every note in the folder against every draft on the hub. Notes and drafts
	 * that match by id (or by the 8-character id at the end of the file name, as the apps name
	 * their files) are merged; new notes are sent; drafts only the hub has become notes;
	 * deletions on either side are carried over.
	 */
	async syncAll(): Promise<void> {
		const remote = new Map((await this.options.hub.list()).map(draft => [draft.id.toUpperCase(), draft]));
		const byShort = new Map([...remote.keys()].map(id => [id.slice(0, 8).toLowerCase(), id]));

		// Notes deleted while Obsidian was closed, and deletions this device couldn't send before.
		// When most notes seem gone at once, the folder is more likely missing or not loaded yet
		// than emptied by hand, so nothing is deleted.
		// A note that moved within the folder while sync was off is found again by the id it carries.
		if (Object.values(this.state.paths).some(path => path !== '' && !this.options.notes.exists(path))) {
			const moved = new Map<string, string>();
			for (const path of await this.options.notes.list()) {
				if (!this.inFolder(path) || this.idForPath(path)) continue;
				const text = await this.options.notes.read(path);
				const id = text === null ? undefined : readNote(text).id;
				if (id && !moved.has(id)) moved.set(id, path);
			}
			await this.remember(state => {
				for (const [id, path] of Object.entries(state.paths)) {
					const now = moved.get(id);
					if (path !== '' && now && !this.options.notes.exists(path)) state.paths[id] = now;
				}
			});
		}
		const known = Object.entries(this.state.paths);
		const gone = known.filter(([, path]) => path === '' || !this.options.notes.exists(path));
		if (gone.length && (gone.length <= 3 || gone.length * 2 <= known.length)) {
			for (const [id] of gone) await this.lock(id, () => this.removeDraft(id));
		} else if (gone.length) {
			this.options.log?.(`${gone.length} draft notes are missing from the folder; they weren’t deleted on the hub. Delete them again in Obsidian if you meant to.`);
		}

		const seen = new Set<string>();
		for (const path of await this.options.notes.list()) {
			if (!this.inFolder(path)) continue;
			const text = await this.options.notes.read(path);
			if (text === null) continue;
			const note = readNote(text);
			let id = this.identify(path, note);
			// Only a file matched by its name is tied to a draft here; an id the note carries goes
			// through absorb's check for a copied note.
			let matched: string | undefined;
			if (!id) {
				// A file the apps wrote, synced into the vault some other way: match it by its name.
				const short = path.match(SHORT_ID)?.[1]?.toLowerCase();
				const match = short ? byShort.get(short) : undefined;
				if (match && !(match in this.state.paths)) id = matched = match;
			}
			// Read again under the lock: a live change written into the note since the read above
			// would otherwise be undone by the older text.
			// The note may also have been renamed or removed since: then it isn't at this path any more.
			const absorbLatest = async () => {
				if (!this.options.notes.exists(path)) return null;
				return this.absorb(path, (await this.options.notes.read(path)) ?? text, matched);
			};
			const outcome = await (id ? this.lock(id, absorbLatest) : absorbLatest());
			if (!outcome) { if (id) seen.add(id); continue; }
			seen.add(outcome.id);
			await this.lock(outcome.id, () => this.reconcile(outcome.id, remote.get(outcome.id)));
		}

		for (const [id, summary] of remote) {
			if (seen.has(id) || summary.deleted) continue;
			await this.lock(id, () => this.pull(id));
		}
	}

	/** One draft that this device has, against the hub's summary of it (none if the hub lacks it). */
	private async reconcile(id: string, summary: DraftSummary | undefined): Promise<void> {
		const doc = await this.doc(id);
		if (!summary) { await this.push(id); return; }
		if (summary.deleted) { await this.pull(id); return; }
		if (sameHeads(heads(doc), summary.heads)) return;
		const synced = this.state.synced[id] ?? [];
		// Only this device changed it since the last sync: sending is enough.
		if (sameHeads(synced, summary.heads)) await this.push(id);
		else await this.pull(id);
	}

	/** The hub said a draft changed (the events socket). */
	async remoteChanged(summary: DraftSummary): Promise<void> {
		const id = summary.id.toUpperCase();
		const live = this.live.get(id);
		if (live?.open) return;
		await this.lock(id, async () => {
			const known = this.docs.has(id) || this.state.paths[id] !== undefined;
			if (!known) { if (!summary.deleted) await this.pull(id); return; }
			if (sameHeads(heads(await this.doc(id)), summary.heads)) return;
			await this.pull(id);
		});
	}

	// Live editing: one socket of Automerge sync messages for the draft open in the editor.

	/** Opens live sync for the note at `path`, closing any other. */
	async openLive(path: string): Promise<void> {
		const id = this.idForPath(path);
		for (const other of [...this.live.keys()]) if (other !== id) this.closeLive(other);
		if (!id || this.live.has(id)) return;
		await this.doc(id);
		const socket = this.options.hub.live(id);
		const live: Live = { socket, sync: Automerge.initSyncState(), open: false, peers: new Map(), caret: null, sent: '' };
		this.live.set(id, live);
		socket.addEventListener('open', () => {
			live.open = true;
			this.flushLive(id, live);
			void this.lock(id, () => this.sendPresence(id, live)).catch(() => {});
		});
		socket.addEventListener('message', event => {
			if (typeof event.data === 'string') { this.receivePresence(id, live, event.data); return; }
			const bytes = messageBytes(event.data);
			if (bytes) void this.lock(id, () => this.receiveLive(id, live, bytes)).catch(error => this.options.log?.('Live sync failed.', error));
		});
		const closed = () => {
			if (this.live.get(id) !== live) return;
			this.live.delete(id);
			this.clearCursors(id, live);
			// Whatever didn't go out live is sent the ordinary way.
			if (live.open) void this.lock(id, () => this.push(id)).catch(() => {});
		};
		socket.addEventListener('close', closed);
		socket.addEventListener('error', closed);
	}

	closeLive(id?: string): void {
		for (const [key, live] of [...this.live]) {
			if (id && key !== id) continue;
			this.live.delete(key);
			this.clearCursors(key, live);
			try { live.socket.close(); } catch { /* already closed */ }
		}
	}

	isLive(path: string): boolean {
		const id = this.idForPath(path);
		return !!id && !!this.live.get(id)?.open;
	}

	private flushLive(id: string, live: Live): void {
		const doc = this.docs.get(id);
		if (!doc) return;
		for (let round = 0; round < 10; round++) {
			const [sync, message] = Automerge.generateSyncMessage(doc, live.sync);
			live.sync = sync;
			if (!message) break;
			live.socket.send(message);
		}
	}

	private async receiveLive(id: string, live: Live, message: Uint8Array): Promise<void> {
		const path = this.state.paths[id];
		const text = path ? await this.options.notes.read(path) : null;
		const typed = path && text !== null ? (await this.absorb(path, text, id)).changed : false;
		const before = await this.doc(id);
		const [doc, sync] = Automerge.receiveSyncMessage(before, live.sync, message);
		live.sync = sync;
		// Automerge retires the document it was given, whether or not anything changed.
		this.docs.set(id, doc);
		if (!sameHeads(heads(doc), heads(before))) {
			await this.keep(id, doc);
			if (doc.deleted === true) { this.closeLive(id); await this.pull(id); return; }
			await this.reflect(id);
			await this.showCursors(id, live);
		}
		this.flushLive(id, live);
		// Typing taken in here won't reach `send` (the note then matches the document), so the
		// caret that waited for it goes now.
		if (typed) await this.sendPresence(id, live);
	}

	// Cursors: each device on a live draft says where its caret is (a presence frame), and the
	// hub relays that to the others.

	/** This device's caret moved to `offset` in the note at `path`. */
	async moveCaret(path: string, offset: number): Promise<void> {
		const id = this.idForPath(path);
		const live = id ? this.live.get(id) : undefined;
		if (!id || !live) return;
		live.caret = offset;
		if (live.open) await this.lock(id, () => this.sendPresence(id, live));
	}

	/**
	 * Sends the caret as an Automerge cursor on the body, plus its index in code points. Skipped
	 * while the note has typing the document hasn't taken in yet; it goes out after that typing does.
	 */
	private async sendPresence(id: string, live: Live): Promise<void> {
		const name = this.options.deviceName?.();
		const path = this.state.paths[id];
		const doc = this.docs.get(id);
		if (!name || !path || !doc || live.caret === null || !live.open || this.live.get(id) !== live) return;
		const text = await this.options.notes.read(path);
		if (text === null) return;
		const body = readDoc(doc, id).body;
		const index = noteToBody(text, live.caret, body);
		if (index === null) return;
		let cursor: string | null = null;
		// At the very end there is no character to hold on to: the index says where it is.
		if (index < body.length) { try { cursor = Automerge.getCursor(doc, ['body'], index); } catch { cursor = null; } }
		const frame = presenceFrame(name, cursor, codePoints(body, index));
		if (frame === live.sent) return;
		live.sent = frame;
		try { live.socket.send(frame); } catch { /* closing */ }
	}

	private receivePresence(id: string, live: Live, text: string): void {
		const presence = parsePresence(text);
		if (!presence || this.live.get(id) !== live) return;
		if (presence.gone) live.peers.delete(presence.peer);
		else live.peers.set(presence.peer, presence);
		void this.lock(id, () => this.showCursors(id, live)).catch(() => {});
	}

	/** Places every other device's caret in the note and hands them to `onCursors`. */
	private async showCursors(id: string, live: Live): Promise<void> {
		const path = this.state.paths[id];
		const doc = this.docs.get(id);
		if (!this.options.onCursors || !path || !doc || this.live.get(id) !== live) return;
		const text = await this.options.notes.read(path);
		if (text === null) return;
		const body = readDoc(doc, id).body;
		const cursors: RemoteCursor[] = [];
		for (const presence of live.peers.values()) {
			let index: number | null = null;
			if (presence.cursor) { try { index = Automerge.getCursorPosition(doc, ['body'], presence.cursor); } catch { index = null; } }
			if (index === null && presence.index !== undefined) index = utf16Offset(body, presence.index);
			if (index === null) continue;
			cursors.push({ peer: presence.peer, name: presence.name ?? 'Another device', offset: bodyToNote(text, body, index), color: peerColor(presence.peer) });
		}
		this.options.onCursors(path, cursors);
	}

	private clearCursors(id: string, live: Live): void {
		const had = live.peers.size > 0;
		live.peers.clear();
		const path = this.state.paths[id];
		if (had && path) this.options.onCursors?.(path, []);
	}
}

export { ID_KEY };
