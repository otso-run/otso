/** The lists Obsidian shows while a draft is written, and the Tags window. */
import { App, EditorSuggest, Modal, Platform, prepareSimpleSearch, type Editor, type EditorPosition, type EditorSuggestContext, type EditorSuggestTriggerInfo, type TFile } from 'obsidian';
import { addTags, label, linkQuery, markdownLink, mentionQuery, people, suggestedTags, type Followed, type Post, type PostLinks } from './links';

/** What the lists are made from, as last read from the site. */
export interface Sources {
	isDraft(file: TFile): boolean;
	links(): PostLinks;
	follows(): Followed[];
}

/** Whether a line is in the note's properties. */
function inProperties(editor: Editor, line: number): boolean {
	if (editor.getLine(0).trim() !== '---') return false;
	for (let n = 1; n <= line; n++) if (editor.getLine(n).trim() === '---') return n === line;
	return true;
}

type Target = { post: Post } | { note: TFile };

/** `[[` in a draft: the site's posts first, then the vault's notes. With no post to offer, Obsidian's own list shows. */
export class LinkSuggest extends EditorSuggest<Target> {
	constructor(app: App, private readonly sources: Sources) { super(app); this.setInstructions([{ command: '↵', purpose: 'to link' }]); }

	onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!file || !this.sources.isDraft(file) || inProperties(editor, cursor.line)) return null;
		const typed = linkQuery(editor.getLine(cursor.line).slice(0, cursor.ch));
		if (!typed || !this.sources.links().matching(typed.name, 1).length) return null;
		return { start: { line: cursor.line, ch: typed.start }, end: cursor, query: typed.name };
	}

	getSuggestions(context: EditorSuggestContext): Target[] {
		const posts = this.sources.links().matching(context.query);
		const query = context.query.trim();
		if (!query) return posts.map(post => ({ post }));
		const matches = prepareSimpleSearch(query);
		const linked = new Set(posts.map(post => post.url));
		const notes = this.app.vault.getMarkdownFiles()
			// A published note is already in the list as its post.
			.filter(note => note !== context.file && matches(note.basename) && !linked.has(String(this.app.metadataCache.getFileCache(note)?.frontmatter?.url ?? '')))
			.slice(0, 5);
		return [...posts.map(post => ({ post })), ...notes.map(note => ({ note }))];
	}

	renderSuggestion(target: Target, el: HTMLElement): void {
		el.addClass('mod-complex');
		const content = el.createDiv({ cls: 'suggestion-content' });
		content.createDiv({ cls: 'suggestion-title', text: 'post' in target ? label(target.post) : target.note.basename });
		content.createDiv({ cls: 'suggestion-note', text: 'post' in target ? decodePath(target.post.url) : target.note.path });
		el.createDiv({ cls: 'suggestion-aux' }).createSpan({ cls: 'suggestion-flair', text: 'post' in target ? 'Post' : 'Note' });
	}

	selectSuggestion(target: Target): void {
		const { context } = this;
		if (!context) return;
		const { editor, start } = context;
		const line = editor.getLine(context.end.line);
		const typed = linkQuery(line.slice(0, context.end.ch));
		// Obsidian closes the brackets as they are typed; they go with the ones that opened it.
		const end = { line: context.end.line, ch: context.end.ch + (line.startsWith(']]', context.end.ch) ? 2 : 0) };
		const link = 'post' in target ? markdownLink(typed?.label ?? label(target.post), target.post.url)
			: `[[${this.app.metadataCache.fileToLinktext(target.note, context.file.path)}${typed?.label ? `|${typed.label}` : ''}]]`;
		editor.replaceRange(link, start, end);
		editor.setCursor({ line: start.line, ch: start.ch + link.length });
	}
}

const decodePath = (url: string) => { try { return decodeURI(new URL(url).pathname); } catch { return url; } };

/** `@` in a draft: the people followed on Bluesky and Mastodon. */
export class MentionSuggest extends EditorSuggest<Followed> {
	constructor(app: App, private readonly sources: Sources) { super(app); this.setInstructions([{ command: '↵', purpose: 'to mention' }]); }

	onTrigger(cursor: EditorPosition, editor: Editor, file: TFile | null): EditorSuggestTriggerInfo | null {
		if (!file || !this.sources.isDraft(file) || inProperties(editor, cursor.line)) return null;
		const typed = mentionQuery(editor.getLine(cursor.line).slice(0, cursor.ch));
		if (!typed || !people(typed.name, this.sources.follows(), 1).length) return null;
		return { start: { line: cursor.line, ch: typed.start }, end: cursor, query: typed.name };
	}

	getSuggestions(context: EditorSuggestContext): Followed[] { return people(context.query, this.sources.follows()); }

	renderSuggestion(person: Followed, el: HTMLElement): void {
		el.addClass('mod-complex');
		const content = el.createDiv({ cls: 'suggestion-content' });
		content.createDiv({ cls: 'suggestion-title', text: person.name });
		content.createDiv({ cls: 'suggestion-note', text: '@' + person.handle });
	}

	selectSuggestion(person: Followed): void {
		const { context } = this;
		if (!context) return;
		const { editor, start, end } = context;
		const spaced = /^\s/.test(editor.getLine(end.line).slice(end.ch));
		const handle = '@' + person.handle + (spaced ? '' : ' ');
		editor.replaceRange(handle, start, end);
		editor.setCursor({ line: start.line, ch: start.ch + handle.length + (spaced ? 1 : 0) });
	}
}

/** A draft's tags as pills to take off, a field to add more, and the site's tags to pick from. */
export class TagsModal extends Modal {
	private input!: HTMLInputElement;

	constructor(app: App, name: string, private tags: string[], private readonly known: string[], private readonly done: (tags: string[]) => void) {
		super(app);
		this.setTitle(`Tags for “${name}”`);
	}

	onOpen(): void {
		const pills = this.contentEl.createDiv({ cls: 'otso-tags' });
		this.input = this.contentEl.createEl('input', { type: 'text', cls: 'otso-tags-input', attr: { placeholder: 'Add a tag', 'aria-label': 'Add a tag', autocapitalize: 'off', spellcheck: 'false' } });
		const offered = this.contentEl.createDiv({ cls: 'otso-tags' });
		const draw = () => {
			pills.empty();
			for (const tag of this.tags) {
				const pill = pills.createEl('button', { cls: 'otso-tag is-on', attr: { 'aria-label': `Remove ${tag}` } });
				pill.createSpan({ text: tag });
				pill.createSpan({ text: '×', cls: 'otso-tag-remove' });
				pill.addEventListener('click', () => { this.tags = this.tags.filter(item => item !== tag); draw(); this.input.focus(); });
			}
			offered.empty();
			for (const tag of suggestedTags(this.input.value, this.tags, this.known)) {
				offered.createEl('button', { cls: 'otso-tag', text: tag }).addEventListener('click', () => { add(tag); this.input.focus(); });
			}
		};
		const add = (value: string) => { this.tags = addTags(this.tags, value); this.input.value = ''; draw(); };
		this.input.addEventListener('input', () => { if (this.input.value.endsWith(',')) add(this.input.value); else draw(); });
		this.input.addEventListener('keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'Enter') {
				event.preventDefault();
				// Return adds what is typed, and on an empty field closes the window.
				if (this.input.value.trim()) add(this.input.value); else this.finish();
			} else if (event.key === 'Tab' && this.input.value.trim()) {
				const [first] = suggestedTags(this.input.value, this.tags, this.known, 1);
				if (first) { event.preventDefault(); add(first); }
			} else if (event.key === 'Backspace' && !this.input.value) { this.tags = this.tags.slice(0, -1); draw(); }
		});
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Done', cls: 'mod-cta' }).addEventListener('click', () => this.finish());
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		draw();
		// Obsidian focuses the window's first button once it opens, which would be a tag's.
		if (!Platform.isMobile) window.setTimeout(() => this.input.focus());
	}

	/** A tag still in the field counts too. */
	private finish(): void { this.done(addTags(this.tags, this.input.value)); this.close(); }

	onClose(): void { this.contentEl.empty(); }
}
