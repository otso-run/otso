/**
 * Otso for Obsidian. Notes in the drafts folder are Otso drafts: they sync both ways with the
 * other Otso apps through the drafts hub (live while a note is open), show up in a Base, and
 * post to your website with Micropub.
 */
import type { EditorView } from '@codemirror/view';
import {
	App, FuzzySuggestModal, MarkdownView, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, TFolder,
	normalizePath, requestUrl, type Menu, type MenuItem, type ObsidianProtocolData, type RequestUrlParam
} from 'obsidian';
import { draftsBase } from './base';
import { cursorExtension, showCursors } from './cursors';
import { SyncEngine, type DocStore, type EngineState, type Notes } from './engine';
import { HubClient, HubError, type DraftSummary, type Http as HubHttp, type Socket } from './hub';
import { betterName, freeName, givenName, namesIn, pathParts } from './name';
import {
	discover, finishSignIn, KINDS, MAIN_KINDS, OtsoError, publish, startSignIn,
	type Account, type Http as WebHttp, type PendingSignIn
} from './micropub';
import { PostLinks } from './links';
import { changeType, ID_KEY, noteType, readNote, TARGET_KINDS, writeNote } from './note';
import { emptySite, refreshSite, siteTags, type SiteData } from './site';
import { LinkSuggest, MentionSuggest, TagsModal, type Sources } from './suggest';

interface Settings {
	me: string;
	micropub: string;
	scope: string;
	hub: string;
	folder: string;
	sync: boolean;
	live: boolean;
	afterPublish: 'move' | 'trash';
	publishedFolder: string;
	markdown: boolean;
	/** The name beside this device's caret in the other apps; empty keeps the caret to itself. */
	deviceName: string;
	cursors: boolean;
}

interface Data { settings: Settings; state: EngineState; pending?: PendingSignIn }

const DEFAULTS: Settings = {
	me: '', micropub: '', scope: '', hub: '', folder: 'Otso Drafts', sync: true, live: true,
	afterPublish: 'move', publishedFolder: 'Otso Published', markdown: true,
	deviceName: Platform.isMobile ? 'Obsidian on mobile' : 'Obsidian', cursors: true
};
const SECRET = 'otso-token';
const EDIT_DELAY = 400;
const SAVE_DELAY = 1500;
/** How long a note rests after a change before its file name follows. */
const RENAME_DELAY = 2500;
const FULL_SYNC_EVERY = 5 * 60_000;
/** How long the caret rests before it is sent, so a held arrow key sends one frame, not dozens. */
const CARET_DELAY = 80;
/** How often the plugin sees whether the site's posts and the people followed are due to be read again. */
const SITE_EVERY = 30 * 60_000;

/** `requestUrl` (not held to CORS, and on mobile too) in the shape the sync and Micropub code use. */
async function request(params: { url: string; method: string; headers: Record<string, string>; body?: ArrayBuffer | string }) {
	const options: RequestUrlParam = { url: params.url, method: params.method, headers: params.headers, throw: false };
	if (params.body !== undefined) options.body = params.body;
	if (params.headers['Content-Type']) options.contentType = params.headers['Content-Type'];
	const response = await requestUrl(options);
	let text = '';
	try { text = response.text; } catch { /* binary */ }
	return { status: response.status, text, arrayBuffer: response.arrayBuffer, headers: response.headers };
}
const hubHttp: HubHttp = request;
const webHttp: WebHttp = request;

/** The smallest replacement that turns `before` into `after`, so the cursor and selection stay put. */
function difference(before: string, after: string): { from: number; to: number; insert: string } | null {
	if (before === after) return null;
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let end = 0;
	while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
	return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

export default class OtsoPlugin extends Plugin {
	settings: Settings = { ...DEFAULTS };
	private data: Data = { settings: this.settings, state: { paths: {}, synced: {} } };
	engine: SyncEngine | null = null;
	private events: Socket | null = null;
	private eventsRetry = 2000;
	private eventsTimer: number | null = null;
	private timers = new Map<string, number>();
	private renames = new Map<string, number>();
	private lastOpen: TFile | null = null;
	private status!: HTMLElement;
	private saving: number | null = null;
	private stopped = false;
	private editors = new Set<EditorView>();
	private caretTimer: number | null = null;
	private site: SiteData = emptySite('');
	private links = new PostLinks([]);
	private refreshing = false;

	async onload(): Promise<void> {
		const saved = (await this.loadData()) as Partial<Data> | null;
		this.settings = { ...DEFAULTS, ...(saved?.settings ?? {}) };
		this.data = { settings: this.settings, state: saved?.state ?? { paths: {}, synced: {} }, pending: saved?.pending };

		this.status = this.addStatusBarItem();
		this.addSettingTab(new OtsoSettingTab(this.app, this));
		this.registerObsidianProtocolHandler('otso-auth', params => { void this.finishSignIn(params); });
		this.addRibbonIcon('send', 'Publish with Otso', () => { void this.publishActive(); });

		this.addCommand({ id: 'new-draft', name: 'New draft', callback: () => new KindModal(this.app, kind => { void this.newDraft(kind); }).open() });
		this.addCommand({
			id: 'publish', name: 'Publish this draft',
			checkCallback: checking => {
				const file = this.app.workspace.getActiveFile();
				if (!file || !this.isDraft(file)) return false;
				if (!checking) void this.publishFile(file);
				return true;
			}
		});
		this.addCommand({
			id: 'tags', name: 'Edit this draft’s tags',
			checkCallback: checking => {
				const file = this.app.workspace.getActiveFile();
				if (!file || !this.isDraft(file)) return false;
				if (!checking) void this.editTags(file);
				return true;
			}
		});
		this.addCommand({
			id: 'copy-link', name: 'Copy link to this post',
			checkCallback: checking => {
				const file = this.app.workspace.getActiveFile();
				const url = file && this.postURL(file);
				if (!url) return false;
				if (!checking) void this.copyLink(url);
				return true;
			}
		});
		this.addCommand({ id: 'sync', name: 'Sync drafts now', callback: () => { void this.syncNow(true); } });
		this.addCommand({ id: 'create-base', name: 'Create drafts Base', callback: () => { void this.createBase(); } });

		// "Publish with Otso" and "Post type" in a draft's menu: the file explorer's, a tab's and a
		// Base row's, and the one in the note's text. Several selected drafts change type together.
		const draftMenu = (menu: Menu, file: TFile) => {
			menu.addItem(item => item.setTitle('Publish with Otso').setIcon('send').onClick(() => { void this.publishFile(file); }));
			menu.addItem(item => item.setTitle('Tags…').setIcon('tags').onClick(() => { void this.editTags(file); }));
			this.addTypeMenu(menu, [file]);
		};
		// "Copy link to post" on a published note.
		const postMenu = (menu: Menu, file: TFile) => {
			const url = this.postURL(file);
			if (url) menu.addItem(item => item.setTitle('Copy link to post').setIcon('link').onClick(() => { void this.copyLink(url); }));
		};
		this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
			if (file instanceof TFile) { if (this.isDraft(file)) draftMenu(menu, file); else postMenu(menu, file); }
			// "New post" on the drafts folder and the folders inside it.
			if (file instanceof TFolder && this.holdsDrafts(file)) this.addKindMenu(menu, 'New post', 'square-pen', kind => { void this.newDraft(kind, file.path); });
		}));
		this.registerEvent(this.app.workspace.on('editor-menu', (menu, _editor, info) => {
			if (info.file) { if (this.isDraft(info.file)) draftMenu(menu, info.file); else postMenu(menu, info.file); }
		}));
		this.registerEvent(this.app.workspace.on('files-menu', (menu, files) => {
			const drafts = files.filter((file): file is TFile => file instanceof TFile && this.isDraft(file));
			if (drafts.length) this.addTypeMenu(menu, drafts);
		}));

		// Other devices' carets in the editor, and this device's sent as it moves.
		this.registerEditorExtension(cursorExtension(this.editors, (path, offset) => this.caretMoved(path, offset)));

		// The site's posts after [[ and the people followed after @, in drafts.
		const sources: Sources = { isDraft: file => this.isDraft(file), links: () => this.links, follows: () => this.site.follows };
		const suggests = [new LinkSuggest(this.app, sources), new MentionSuggest(this.app, sources)];
		for (const suggest of suggests) this.registerEditorSuggest(suggest);
		// Obsidian asks its lists in order, its own [[ first; that isn't in its published types. Without it, Obsidian's shows.
		const order = (this.app.workspace as unknown as { editorSuggest?: { suggests?: unknown[] } }).editorSuggest?.suggests;
		if (Array.isArray(order)) order.sort((a, b) => Number((suggests as unknown[]).includes(b)) - Number((suggests as unknown[]).includes(a)));

		// A draft's file name follows its title or slug a moment after they change, and its first
		// words once the person has left the note.
		this.registerEvent(this.app.vault.on('modify', file => {
			if (!(file instanceof TFile) || !this.isDraft(file)) return;
			const previous = this.renames.get(file.path);
			if (previous !== undefined) window.clearTimeout(previous);
			const path = file.path;
			this.renames.set(path, window.setTimeout(() => { this.renames.delete(path); void this.tidyName(file); }, RENAME_DELAY));
		}));
		this.registerEvent(this.app.workspace.on('file-open', file => {
			const left = this.lastOpen;
			this.lastOpen = file;
			if (left && left !== file) void this.tidyName(left);
		}));

		this.app.workspace.onLayoutReady(() => {
			void this.start().then(() => this.tidyNames());
			void this.loadSite().then(() => this.refreshSite());
			this.registerInterval(window.setInterval(() => { void this.refreshSite(); }, SITE_EVERY));
		});
	}

	onunload(): void {
		for (const timer of this.renames.values()) window.clearTimeout(timer);
		this.stopSync();
	}

	// Settings and sign-in

	token(): string { return this.app.secretStorage.getSecret(SECRET) ?? ''; }

	account(): Account | null {
		const token = this.token();
		return this.settings.me && this.settings.micropub && token ? { me: this.settings.me, micropub: this.settings.micropub, scope: this.settings.scope, token } : null;
	}

	async save(): Promise<void> {
		this.data.settings = this.settings;
		await this.saveData(this.data);
	}

	private saveSoon(): void {
		if (this.saving !== null) window.clearTimeout(this.saving);
		this.saving = window.setTimeout(() => { this.saving = null; void this.save(); }, 500);
	}

	async signIn(site: string): Promise<void> {
		try {
			const configuration = await discover(site, webHttp);
			this.data.pending = await startSignIn(configuration);
			await this.save();
			window.open(this.data.pending.url);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	private async finishSignIn(params: ObsidianProtocolData): Promise<void> {
		const pending = this.data.pending;
		if (!pending) { new Notice('Start signing in from Otso’s settings first.'); return; }
		try {
			const account = await finishSignIn(pending, params as unknown as Record<string, string>, webHttp);
			this.app.secretStorage.setSecret(SECRET, account.token);
			this.settings.me = account.me;
			this.settings.micropub = account.micropub;
			this.settings.scope = account.scope;
			this.data.pending = undefined;
			await this.save();
			new Notice(`Signed in to ${new URL(account.me).host}.`);
			await this.restart();
			void this.refreshSite();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	async signOut(): Promise<void> {
		this.stopSync();
		this.app.secretStorage.setSecret(SECRET, '');
		this.settings.me = this.settings.micropub = this.settings.scope = '';
		this.setSite(emptySite(''));
		if (await this.app.vault.adapter.exists(this.sitePath())) await this.app.vault.adapter.remove(this.sitePath());
		await this.save();
		this.setStatus('');
	}

	// What the site knows: its posts, tags and the people followed

	private pluginDir(): string { return this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`; }
	private sitePath(): string { return normalizePath(`${this.pluginDir()}/site.json`); }

	private setSite(data: SiteData): void { this.site = data; this.links = new PostLinks(data.posts); }

	private async loadSite(): Promise<void> {
		try {
			const saved = JSON.parse(await this.app.vault.adapter.read(this.sitePath())) as SiteData;
			if (saved.me && saved.me === this.settings.me) this.setSite({ ...emptySite(saved.me), ...saved });
		} catch { /* nothing kept yet */ }
	}

	/** Reads again what is old. `now` looks for new posts even if it just did. */
	private async refreshSite(now = false): Promise<void> {
		const account = this.account();
		if (!account || this.refreshing) return;
		this.refreshing = true;
		try {
			const before = now ? { ...this.site, checked: 0 } : this.site;
			const data = await refreshSite(before, account, webHttp, Date.now(), error => console.warn('Otso:', error));
			// Signed out, or in to another site, while it was read.
			if (this.settings.me !== account.me || JSON.stringify(data) === JSON.stringify(this.site)) return;
			this.setSite(data);
			await this.app.vault.adapter.write(this.sitePath(), JSON.stringify(data));
		} catch (error) { console.warn('Otso:', error); } finally { this.refreshing = false; }
	}

	/** The address of the post a note was published as, from its `url` property. */
	private postURL(file: TFile): string | null {
		const url: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.url;
		if (typeof url !== 'string' || !/^https?:\/\//.test(url) || this.isDraft(file)) return null;
		// Other notes keep a url too, such as web clippings: only the site's own are posts.
		try { return this.settings.me && new URL(url).host === new URL(this.settings.me).host ? url : null; } catch { return null; }
	}

	private async copyLink(url: string): Promise<void> {
		await navigator.clipboard.writeText(url);
		new Notice('Copied the post’s link.');
	}

	/** The post a wiki link in `file` names: a published note's, or the site's only post with that name. */
	private findPost(target: string, file: TFile): string | undefined {
		const note = this.app.metadataCache.getFirstLinkpathDest(target, file.path);
		return (note && this.postURL(note)) || (note ? undefined : this.links.named(target)?.url);
	}

	// Sync

	folder(): string { return normalizePath(this.settings.folder || DEFAULTS.folder); }

	isDraft(file: TFile): boolean {
		return this.engine ? this.engine.inFolder(file.path) : file.extension === 'md' && file.path.startsWith(this.folder() + '/');
	}

	/** The drafts folder, or a folder in it whose notes are drafts too (not the pictures' media folder). */
	private holdsDrafts(folder: TFolder): boolean {
		const root = this.folder();
		return folder.path === root || (folder.path.startsWith(root + '/') && !folder.path.slice(root.length + 1).split('/').includes('media'));
	}

	private setStatus(text: string): void { this.status.setText(text ? `Otso: ${text}` : ''); }

	async restart(): Promise<void> { this.stopSync(); await this.start(); }

	private async start(): Promise<void> {
		this.stopped = false;
		const token = this.token();
		if (!this.settings.sync || !this.settings.hub || !token) { this.engine = null; this.setStatus(''); return; }
		const hub = new HubClient(this.settings.hub, () => this.token(), hubHttp, (url, protocols) => new WebSocket(url, protocols) as unknown as Socket);
		this.engine = new SyncEngine({
			folder: this.folder(), notes: this.notes(), docs: this.docStore(), hub,
			state: this.data.state, saveState: state => { this.data.state = state; this.saveSoon(); },
			log: (message, error) => { console.warn('Otso:', message, error ?? ''); },
			deviceName: () => (this.settings.cursors ? this.settings.deviceName.trim() : ''),
			onCursors: (path, cursors) => showCursors(this.editors, path, this.settings.cursors ? cursors : [])
		});
		this.watchVault();
		await this.syncNow(false);
		this.listen(hub);
		this.registerInterval(window.setInterval(() => { void this.syncNow(false); }, FULL_SYNC_EVERY));
		this.followActiveNote();
	}

	private stopSync(): void {
		this.stopped = true;
		this.engine?.closeLive();
		this.engine = null;
		if (this.eventsTimer !== null) window.clearTimeout(this.eventsTimer);
		this.events?.close();
		this.events = null;
		if (this.caretTimer !== null) window.clearTimeout(this.caretTimer);
		this.caretTimer = null;
		for (const timer of this.timers.values()) window.clearTimeout(timer);
		this.timers.clear();
	}

	async syncNow(announce: boolean): Promise<void> {
		const engine = this.engine;
		if (!engine) {
			if (announce) new Notice(this.token() ? 'Add the drafts hub address in Otso’s settings to sync drafts.' : 'Sign in to your website in Otso’s settings first.');
			return;
		}
		this.setStatus('syncing…');
		try {
			await engine.syncAll();
			this.setStatus(`synced ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
			if (announce) new Notice('Drafts are in sync.');
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.setStatus(error instanceof HubError && error.status === 401 ? 'sign in again' : 'offline');
			if (announce || (error instanceof HubError && error.status === 401)) new Notice(message);
		}
	}

	/** The hub's change feed, reconnecting with a growing delay. */
	private listen(hub: HubClient): void {
		if (this.stopped) return;
		const socket = hub.events();
		this.events = socket;
		let ping: number | null = null;
		socket.addEventListener('open', () => {
			this.eventsRetry = 2000;
			ping = window.setInterval(() => { try { socket.send('ping'); } catch { /* closing */ } }, 30_000);
		});
		socket.addEventListener('message', event => {
			if (typeof event.data !== 'string' || event.data === 'pong') return;
			try {
				const message = JSON.parse(event.data) as { type?: string; draft?: DraftSummary };
				if (message.type === 'changed' && message.draft) void this.engine?.remoteChanged(message.draft).catch(error => console.warn('Otso:', error));
			} catch { /* not for us */ }
		});
		socket.addEventListener('close', () => {
			if (ping !== null) window.clearInterval(ping);
			if (this.events !== socket || this.stopped) return;
			this.events = null;
			this.eventsTimer = window.setTimeout(() => { void this.syncNow(false); this.listen(hub); }, this.eventsRetry);
			this.eventsRetry = Math.min(this.eventsRetry * 2, 60_000);
		});
	}

	/** Note edits, renames and deletions in the drafts folder, as they happen. */
	private watchVault(): void {
		const changed = (path: string, delay: number) => {
			const engine = this.engine;
			if (!engine || !engine.inFolder(path)) return;
			const previous = this.timers.get(path);
			if (previous !== undefined) window.clearTimeout(previous);
			this.timers.set(path, window.setTimeout(() => {
				this.timers.delete(path);
				void engine.noteChanged(path).catch(error => this.reportSyncError(error));
			}, delay));
		};
		this.registerEvent(this.app.vault.on('modify', file => { if (file instanceof TFile) changed(file.path, SAVE_DELAY); }));
		this.registerEvent(this.app.vault.on('create', file => { if (file instanceof TFile) changed(file.path, SAVE_DELAY); }));
		this.registerEvent(this.app.vault.on('rename', (file, from) => {
			if (!(file instanceof TFile)) return;
			void this.engine?.noteRenamed(from, file.path).catch(error => this.reportSyncError(error));
			// An edit waiting to go out under the old name goes under the new one.
			changed(file.path, SAVE_DELAY);
		}));
		this.registerEvent(this.app.vault.on('delete', file => {
			if (file instanceof TFile) void this.engine?.noteDeleted(file.path).catch(error => this.reportSyncError(error));
		}));
		// Typing in an open draft goes out within a moment, without waiting for Obsidian to save it.
		this.registerEvent(this.app.workspace.on('editor-change', (_editor, info) => {
			if (info.file) changed(info.file.path, this.engine?.isLive(info.file.path) ? EDIT_DELAY / 2 : EDIT_DELAY * 3);
		}));
	}

	private caretMoved(path: string, offset: number): void {
		if (!this.settings.cursors || !this.engine?.isLive(path)) return;
		if (this.caretTimer !== null) window.clearTimeout(this.caretTimer);
		this.caretTimer = window.setTimeout(() => {
			this.caretTimer = null;
			void this.engine?.moveCaret(path, offset).catch(error => console.warn('Otso:', error));
		}, CARET_DELAY);
	}

	private reportSyncError(error: unknown): void {
		console.warn('Otso:', error);
		if (error instanceof HubError && error.status === 401) { this.setStatus('sign in again'); new Notice(error.message); }
	}

	/** Live sync for whichever draft is open in the active tab. */
	private followActiveNote(): void {
		const update = () => {
			const engine = this.engine;
			if (!engine) return;
			const file = this.app.workspace.getActiveFile();
			if (!this.settings.live || !file || !engine.inFolder(file.path)) { engine.closeLive(); return; }
			void engine.openLive(file.path).catch(error => console.warn('Otso:', error));
		};
		this.registerEvent(this.app.workspace.on('file-open', update));
		update();
	}

	private notes(): Notes {
		const vault = this.app.vault;
		const file = (path: string) => { const found = vault.getAbstractFileByPath(path); return found instanceof TFile ? found : null; };
		const editors = (path: string) => this.app.workspace.getLeavesOfType('markdown')
			.map(leaf => leaf.view)
			.filter((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === path);
		const ensureFolder = async (path: string) => {
			const parent = path.split('/').slice(0, -1).join('/');
			if (parent && !(vault.getAbstractFileByPath(parent) instanceof TFolder)) await vault.createFolder(parent).catch(() => {});
		};
		return {
			list: async () => vault.getMarkdownFiles().map(item => item.path),
			read: async path => {
				const open = editors(path)[0];
				if (open) return open.editor.getValue();
				const found = file(path);
				return found ? vault.read(found) : null;
			},
			write: async (path, text) => {
				const open = editors(path);
				if (open.length) {
					for (const view of open) {
						const editor = view.editor;
						const change = difference(editor.getValue(), text);
						if (change) editor.replaceRange(change.insert, editor.offsetToPos(change.from), editor.offsetToPos(change.to), 'otso');
					}
					return;
				}
				const found = file(path);
				if (found) await vault.process(found, () => text);
			},
			create: async (path, text) => { await ensureFolder(path); await vault.create(path, text); },
			trash: async path => { const found = file(path); if (found) await this.app.fileManager.trashFile(found); },
			exists: path => file(path) !== null,
			setId: async (path, id) => {
				const found = file(path);
				if (found) await this.app.fileManager.processFrontMatter(found, (front: Record<string, unknown>) => { front[ID_KEY] = id; });
			}
		};
	}

	private docStore(): DocStore {
		const adapter = this.app.vault.adapter;
		const dir = normalizePath(`${this.pluginDir()}/drafts`);
		const path = (id: string) => `${dir}/${id}.automerge`;
		return {
			load: async id => (await adapter.exists(path(id))) ? new Uint8Array(await adapter.readBinary(path(id))) : null,
			save: async (id, bytes) => {
				if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
				await adapter.writeBinary(path(id), bytes.slice().buffer);
			},
			remove: async id => { if (await adapter.exists(path(id))) await adapter.remove(path(id)); }
		};
	}

	// File names

	private async tidyNames(): Promise<void> {
		for (const file of this.app.vault.getMarkdownFiles()) if (this.isDraft(file)) await this.tidyName(file);
	}

	/**
	 * Renames a draft's note after its title, slug or first words, unless the person named it. The
	 * note being written keeps its name while only its first words would change it, unless `now`.
	 */
	private async tidyName(file: TFile, now = false): Promise<void> {
		const notes = this.notes();
		const text = await notes.read(file.path);
		const id = text === null ? undefined : readNote(text).id;
		if (!id) return;
		const work = async () => {
			// Read again: a sync may have run, or the note may be gone or published.
			const latest = this.app.vault.getAbstractFileByPath(file.path) === file && this.isDraft(file) ? await notes.read(file.path) : null;
			if (latest === null) return;
			const note = readNote(latest);
			const { folder, name } = pathParts(file.path);
			if (note.id !== id || (!now && file === this.app.workspace.getActiveFile() && !givenName(note.fields))) return;
			const better = betterName(name, id, note.fields, this.data.state.names?.[id]);
			if (!better) return;
			const free = freeName(better, namesIn(folder, await notes.list()));
			await this.app.fileManager.renameFile(file, normalizePath(`${folder}/${free}.md`));
			// With sync off nothing else notes the move, and the next sync would take the old path for a deleted note.
			if (this.data.state.paths[id]) this.data.state.paths[id] = file.path;
			this.data.state.names = { ...this.data.state.names, [id]: free };
			this.saveSoon();
		};
		try { await (this.engine ? this.engine.exclusive(id, work) : work()); }
		catch (error) { console.warn('Otso: couldn’t rename', file.path, error); }
	}

	// Drafts and publishing

	async newDraft(kind: string, folder = this.folder()): Promise<void> {
		const id = crypto.randomUUID().toUpperCase();
		const meta: Record<string, never> = {};
		let text = writeNote({ id, type: kind, title: '', body: '', meta });
		// Empty properties to fill in, which Obsidian shows in the Properties panel.
		const blanks = ['title', ...(TARGET_KINDS.has(kind) ? ['target'] : []), 'tags'];
		text = text.replace(/\n---\n/, '\n' + blanks.map(key => `${key}: ${key === 'tags' ? '[]' : '""'}`).join('\n') + '\n---\n');
		const name = freeName(kind, namesIn(folder, this.app.vault.getMarkdownFiles().map(item => item.path)));
		const path = normalizePath(`${folder}/${name}.md`);
		this.data.state.names = { ...this.data.state.names, [id]: name };
		this.saveSoon();
		if (!(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) await this.app.vault.createFolder(folder).catch(() => {});
		const file = await this.app.vault.create(path, text);
		await this.app.workspace.getLeaf(false).openFile(file);
	}

	/** "Post type" with every kind of post, the drafts' own ticked when they share one. */
	private addTypeMenu(menu: Menu, files: TFile[]): void {
		const types = new Set(files.map(file => noteType(this.app.metadataCache.getFileCache(file)?.frontmatter?.type)));
		const current = types.size === 1 ? [...types][0] : undefined;
		this.addKindMenu(menu, 'Post type', 'shapes', kind => { void this.setType(files, kind); }, current);
	}

	/** A menu item that opens the kinds of post, `current` ticked: the main ones, then the rest under More. */
	private addKindMenu(menu: Menu, title: string, icon: string, choose: (kind: string) => void, current?: string): void {
		menu.addItem(item => {
			item.setTitle(title).setIcon(icon);
			// Submenus work in Obsidian but aren't in its published types; without them, ask in a list.
			const submenuOf = (item: MenuItem) => (item as MenuItem & { setSubmenu?(): Menu }).setSubmenu?.();
			const submenu = submenuOf(item);
			if (!submenu) { item.onClick(() => new KindModal(this.app, choose).open()); return; }
			const add = (to: Menu, kind: string) => {
				to.addItem(choice => choice.setTitle(kindName(kind)).setChecked(kind === current).onClick(() => choose(kind)));
			};
			const main = KINDS.filter((kind, index) => index < MAIN_KINDS || kind === current);
			for (const kind of main) add(submenu, kind);
			submenu.addSeparator();
			submenu.addItem(more => {
				const rest = submenuOf(more.setTitle('More'));
				for (const kind of KINDS) if (rest && !main.includes(kind)) add(rest, kind);
			});
		});
	}

	/** Changes drafts' type; the change syncs like any other edit to their properties. */
	private async setType(files: TFile[], kind: string): Promise<void> {
		for (const file of files) {
			try {
				await this.saveOpen(file);
				await this.app.fileManager.processFrontMatter(file, (front: Record<string, unknown>) => changeType(front, kind));
				await this.tidyName(file, true);
			} catch (error) {
				new Notice(`Couldn’t change the type of “${file.basename}”. ${error instanceof Error ? error.message : String(error)}`, 10_000);
			}
		}
	}

	/** Edits a draft's tags in a window, with the site's to pick from. */
	private async editTags(file: TFile): Promise<void> {
		const text = await this.notes().read(file.path);
		if (text === null) return;
		const { tags } = readNote(text).fields.meta;
		const current = (Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : []).map(tag => String(tag).trim()).filter(Boolean);
		new TagsModal(this.app, file.basename, current, siteTags(this.site), next => { void this.setTags(file, next); }).open();
	}

	private async setTags(file: TFile, tags: string[]): Promise<void> {
		try {
			await this.saveOpen(file);
			await this.app.fileManager.processFrontMatter(file, (front: Record<string, unknown>) => { front.tags = tags; });
		} catch (error) {
			new Notice(`Couldn’t change the tags of “${file.basename}”. ${error instanceof Error ? error.message : String(error)}`, 10_000);
		}
	}

	/** Typing Obsidian hasn't saved yet goes to the file first, for a change made to the file. */
	private async saveOpen(file: TFile): Promise<void> {
		await this.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view)
			.find((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === file.path)?.save();
	}

	private async publishActive(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file || !this.isDraft(file)) { new Notice(`Open a draft in “${this.folder()}” to publish it.`); return; }
		await this.publishFile(file);
	}

	async publishFile(file: TFile): Promise<void> {
		const account = this.account();
		if (!account) { new Notice('Sign in to your website in Otso’s settings first.'); return; }
		const open = this.app.workspace.getLeavesOfType('markdown').map(leaf => leaf.view).find((view): view is MarkdownView => view instanceof MarkdownView && view.file?.path === file.path);
		const text = open ? open.editor.getValue() : await this.app.vault.read(file);
		const note = readNote(text);
		const draft = { id: note.id ?? '', ...note.fields };
		await this.tidyName(file, true);
		const notice = new Notice('Publishing…', 0);
		try {
			const url = await publish(draft, {
				account, http: webHttp, options: { markdown: this.settings.markdown },
				findPost: target => this.findPost(target, file),
				readFile: async (source, attachment) => {
					const target = attachment
						? this.app.vault.getAbstractFileByPath(normalizePath(`${file.parent?.path ?? this.folder()}/${source}`))
						: this.app.metadataCache.getFirstLinkpathDest(source, file.path);
					if (!(target instanceof TFile)) return null;
					return { name: target.name, type: mimeType(target.extension), data: await this.app.vault.readBinary(target) };
				}
			});
			notice.hide();
			await this.engine?.notePosted(file.path);
			await this.afterPublish(file, url);
			void this.refreshSite(true);
			const shown = new Notice('', 8000);
			shown.messageEl.createSpan({ text: 'Published. ' });
			shown.messageEl.createEl('a', { text: 'Open the post', href: url });
		} catch (error) {
			notice.hide();
			new Notice(error instanceof OtsoError || error instanceof Error ? error.message : String(error), 10_000);
		}
	}

	/** Moves the note out of the drafts folder (which removes the draft everywhere), or trashes it. */
	private async afterPublish(file: TFile, url: string): Promise<void> {
		if (this.settings.afterPublish === 'trash') { await this.app.fileManager.trashFile(file); return; }
		const folder = normalizePath(this.settings.publishedFolder || DEFAULTS.publishedFolder);
		if (!(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) await this.app.vault.createFolder(folder).catch(() => {});
		let target = normalizePath(`${folder}/${file.name}`);
		for (let n = 2; this.app.vault.getAbstractFileByPath(target); n++) target = normalizePath(`${folder}/${file.basename} ${n}.${file.extension}`);
		await this.app.fileManager.renameFile(file, target);
		const moved = this.app.vault.getAbstractFileByPath(target);
		if (moved instanceof TFile) {
			await this.app.fileManager.processFrontMatter(moved, (front: Record<string, unknown>) => {
				delete front[ID_KEY];
				front.url = url;
			});
		}
	}

	async createBase(): Promise<void> {
		const path = normalizePath(`${this.folder()}.base`);
		const existing = this.app.vault.getAbstractFileByPath(path);
		const file = existing instanceof TFile ? existing : await this.app.vault.create(path, draftsBase(this.folder(), normalizePath(this.settings.publishedFolder || DEFAULTS.publishedFolder)));
		await this.app.workspace.getLeaf(false).openFile(file);
	}
}

function mimeType(extension: string): string {
	const types: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', avif: 'image/avif', svg: 'image/svg+xml', m4a: 'audio/mp4', mp3: 'audio/mpeg' };
	return types[extension.toLowerCase()] ?? 'application/octet-stream';
}

const kindName = (kind: string) => kind[0]!.toUpperCase() + kind.slice(1);

class KindModal extends FuzzySuggestModal<string> {
	constructor(app: App, private readonly choose: (kind: string) => void) {
		super(app);
		this.setPlaceholder('What kind of post?');
	}
	getItems(): string[] { return [...KINDS]; }
	getItemText(item: string): string { return kindName(item); }
	onChooseItem(item: string): void { this.choose(item); }
}

class OtsoSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: OtsoPlugin) { super(app, plugin); }

	display(): void {
		const { containerEl } = this;
		const plugin = this.plugin;
		containerEl.empty();

		new Setting(containerEl).setName('Your website').setHeading();
		const account = plugin.account();
		if (account) {
			new Setting(containerEl)
				.setName(`Signed in to ${new URL(account.me).host}`)
				.setDesc('Posts go to your site’s Micropub endpoint, and the same sign-in opens the drafts hub.')
				.addButton(button => button.setButtonText('Sign out').onClick(async () => { await plugin.signOut(); this.display(); }));
		} else {
			let site = '';
			new Setting(containerEl)
				.setName('Sign in')
				.setDesc('Your website’s address. Your site asks you to approve Otso, then sends you back to Obsidian.')
				.addText(text => text.setPlaceholder('example.com').onChange(value => { site = value; }))
				.addButton(button => button.setButtonText('Sign in').setCta().onClick(() => { if (site.trim()) void plugin.signIn(site); }));
		}

		new Setting(containerEl).setName('Drafts').setHeading();
		new Setting(containerEl)
			.setName('Drafts folder')
			.setDesc('Every note in this folder is an Otso draft.')
			.addText(text => text.setValue(plugin.settings.folder).onChange(async value => { plugin.settings.folder = value.trim() || DEFAULTS.folder; await plugin.save(); }));
		new Setting(containerEl)
			.setName('Drafts hub')
			.setDesc('The address of your drafts hub, which keeps drafts in sync with the Otso apps.')
			.addText(text => text.setPlaceholder('https://drafts.example.com').setValue(plugin.settings.hub).onChange(async value => { plugin.settings.hub = value.trim(); await plugin.save(); }));
		new Setting(containerEl)
			.setName('Sync drafts')
			.setDesc('Turn this off on all but one device if the vault itself syncs between your devices, so each edit reaches the hub once.')
			.addToggle(toggle => toggle.setValue(plugin.settings.sync).onChange(async value => { plugin.settings.sync = value; await plugin.save(); }));
		new Setting(containerEl)
			.setName('Live editing')
			.setDesc('While a draft is open, edits from other devices appear as they are typed.')
			.addToggle(toggle => toggle.setValue(plugin.settings.live).onChange(async value => { plugin.settings.live = value; await plugin.save(); }));
		new Setting(containerEl)
			.setName('Show cursors')
			.setDesc('While a draft is open live, see where your other devices are typing, and show them where you are.')
			.addToggle(toggle => toggle.setValue(plugin.settings.cursors).onChange(async value => { plugin.settings.cursors = value; await plugin.save(); }));
		new Setting(containerEl)
			.setName('Name on your cursor')
			.setDesc('Shown beside your cursor in the other apps, so you can tell this device apart.')
			.addText(text => text.setPlaceholder('Obsidian').setValue(plugin.settings.deviceName).onChange(async value => { plugin.settings.deviceName = value.trim() || DEFAULTS.deviceName; await plugin.save(); }));
		new Setting(containerEl)
			.addButton(button => button.setButtonText('Apply and sync now').setCta().onClick(async () => { await plugin.restart(); await plugin.syncNow(true); }))
			.addButton(button => button.setButtonText('Create drafts Base').onClick(() => { void plugin.createBase(); }));

		new Setting(containerEl).setName('Publishing').setHeading();
		new Setting(containerEl)
			.setName('After publishing')
			.setDesc('A published note leaves the drafts folder, so the draft is removed from your other devices.')
			.addDropdown(dropdown => dropdown
				.addOption('move', 'Move it to the published folder, with the post’s address')
				.addOption('trash', 'Move it to the trash')
				.setValue(plugin.settings.afterPublish)
				.onChange(async value => { plugin.settings.afterPublish = value as Settings['afterPublish']; await plugin.save(); }));
		new Setting(containerEl)
			.setName('Published folder')
			.addText(text => text.setValue(plugin.settings.publishedFolder).onChange(async value => { plugin.settings.publishedFolder = value.trim() || DEFAULTS.publishedFolder; await plugin.save(); }));
		new Setting(containerEl)
			.setName('Send Markdown')
			.setDesc('Mark posts as Markdown (p3k-content-type), for sites that render it. Off sends the text as it is.')
			.addToggle(toggle => toggle.setValue(plugin.settings.markdown).onChange(async value => { plugin.settings.markdown = value; await plugin.save(); }));
	}
}
