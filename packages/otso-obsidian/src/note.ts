/**
 * A draft as an Obsidian note: the Otso apps' Markdown file with YAML front matter, plus one
 * key of its own, `otso-id`, that ties the note to its draft whatever the note is called.
 *
 * Obsidian's Properties panel rewrites front matter in its own style (block lists, unquoted
 * strings), so notes are compared by what they say, never by their text: a note is read into
 * the fields the apps sync, normalised the way the Android writer stores them.
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { slug, toMarkdown, type DraftFields, type JSONValue } from '@otso/drafts-hub/markdown';

export type { DraftFields, JSONValue };

/** The front matter key that holds the draft's id. It is never synced: the id is the draft's own. */
export const ID_KEY = 'otso-id';

/** What a note says: the draft's fields, and the id it carries, if any. */
export interface NoteDraft { id?: string; fields: Omit<DraftFields, 'id'> }

const LISTS = new Set(['tags', 'syndicate-to']);
/** The front matter keys that sync; any other stays in its note. */
export const SYNCED_KEY = /^[a-z][a-z0-9-]*$/;

/** Splits a note into its front matter (null when it has none) and its body. */
export function split(text: string): { yaml: string | null; body: string } {
	const source = text.replace(/\r\n/g, '\n');
	if (!source.startsWith('---\n')) return { yaml: null, body: source };
	const end = source.indexOf('\n---', 3);
	if (end < 0) return { yaml: null, body: source };
	const after = source.indexOf('\n', end + 4);
	return { yaml: source.slice(4, end), body: after < 0 ? '' : source.slice(after + 1) };
}

/** Leading and trailing blank lines don't count, as in the apps' files. */
export function trimBody(body: string): string {
	return body.replace(/^\n+|\n+$/g, '');
}

/**
 * A note's body for a draft whose text is [stored]. Notes leave out the blank lines at the start
 * and end of a draft (the apps' files do too), so when the note's body is the same text, or an edit
 * of it, those lines stay as the draft has them: a line break typed at the end on another device
 * isn't taken away again by this note.
 */
export function keepEdges(stored: string, body: string): string {
	const inner = trimBody(stored);
	if (body === inner) return stored;
	if (!body || !inner) return body;
	const lead = /^\n*/.exec(stored)![0];
	const tail = /\n*$/.exec(stored)![0];
	return lead + body + tail;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function scalar(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (value instanceof Date) return value.toISOString();
	if (typeof value === 'object') return '';
	return String(value);
}

function stringList(value: unknown): string[] {
	const items = Array.isArray(value) ? value.map(scalar) : scalar(value).split(',');
	return items.map(item => item.trim().replace(/^#/, '')).filter(Boolean);
}

function stringMap(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) return undefined;
	const entries = Object.entries(value).map(([key, item]) => [key, scalar(item)] as const).filter(([, item]) => item !== '');
	return entries.length ? Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : undefined;
}

function json(value: unknown): JSONValue | undefined {
	if (value === null || value === undefined) return undefined;
	if (value instanceof Date) return value.toISOString();
	if (typeof value === 'string') return value === '' ? undefined : value;
	if (typeof value === 'number' || typeof value === 'boolean') return value;
	if (Array.isArray(value)) {
		const items = value.map(json).filter((item): item is JSONValue => item !== undefined);
		return items.length ? items : undefined;
	}
	if (isRecord(value)) {
		const entries = Object.entries(value).map(([key, item]) => [key, json(item)] as const).filter((entry): entry is [string, JSONValue] => entry[1] !== undefined);
		return entries.length ? Object.fromEntries(entries) : undefined;
	}
	return undefined;
}

/**
 * One front matter value in the shape the apps store it: text for the scalar keys, lists of
 * text for tags and syndication targets, a map of text for fields, lists of maps of text for
 * legs and attachments, and a boolean for html. Empty values are left out.
 */
export function normalise(key: string, value: unknown): JSONValue | undefined {
	if (LISTS.has(key)) { const items = stringList(value); return items.length ? items : undefined; }
	if (key === 'html') return value === true || value === 'true' ? true : undefined;
	if (key === 'fields') return stringMap(value);
	if (key === 'post-status') return scalar(value).trim() === 'draft' ? 'draft' : undefined;
	if (key === 'legs' || key === 'attachments') {
		const items = (Array.isArray(value) ? value : []).map(stringMap).filter((item): item is Record<string, string> => !!item);
		const kept = key === 'attachments'
			? items.filter(item => item.file).map(item => Object.fromEntries(['file', 'type', 'alt', 'url'].filter(name => item[name]).map(name => [name, item[name]!])))
			: items;
		return kept.length ? kept : undefined;
	}
	if (['target', 'slug', 'published', 'visibility', 'channel', 'location', 'edits', 'site'].includes(key)) {
		const text = scalar(value).trim();
		return text ? text : undefined;
	}
	return json(value);
}

/** The kinds of post that respond to an address, kept in `target`. */
export const TARGET_KINDS: ReadonlySet<string> = new Set(['reply', 'bookmark', 'like', 'repost']);

/** A type as the note's front matter gives it, the way `readNote` reads it. */
export function noteType(value: unknown): string { return slug(scalar(value)) || 'note'; }

/**
 * Changes the kind of post in a note's front matter, in place. A kind that responds to an address
 * gets an empty `target` to fill in; a `target` left empty goes when the new kind has no use for
 * it. Everything else stays, so changing the type back loses nothing.
 */
export function changeType(front: Record<string, unknown>, type: string): void {
	front.type = type;
	if (TARGET_KINDS.has(type)) front.target ??= '';
	else if (!scalar(front.target).trim()) delete front.target;
}

/** Reads a note. A note without front matter is a note-type draft of its whole text. */
export function readNote(text: string): NoteDraft {
	const { body } = split(text);
	// Front matter that Obsidian itself can't read either counts as none: the body is kept.
	const values = frontMatter(text);
	const meta: Record<string, JSONValue> = {};
	for (const [key, value] of Object.entries(values)) {
		// Only keys the apps' files can hold sync; others (say "Due Date") stay in this note alone.
		if (key === 'type' || key === 'title' || key === ID_KEY || !SYNCED_KEY.test(key)) continue;
		const normalised = normalise(key, value);
		if (normalised !== undefined) meta[key] = normalised;
	}
	const id = scalar(values[ID_KEY]).trim();
	return {
		...(id ? { id: id.toUpperCase() } : {}),
		fields: { type: noteType(values.type), title: scalar(values.title), body: trimBody(body), meta }
	};
}

function frontMatter(text: string): Record<string, unknown> {
	const { yaml } = split(text);
	if (yaml === null || !yaml.trim()) return {};
	try { const parsed = parseYaml(yaml, { schema: 'core' }) as unknown; return isRecord(parsed) ? parsed : {}; } catch { return {}; }
}

/**
 * The note for a draft: the apps' Markdown, with the draft's id added to its front matter, and
 * any properties of `local` (the note's current text) that don't sync kept as they were.
 */
export function writeNote(draft: DraftFields, local?: string): string {
	const markdown = toMarkdown(draft);
	const close = markdown.indexOf('\n---', 3);
	const kept = Object.fromEntries(Object.entries(local ? frontMatter(local) : {}).filter(([key]) => key !== 'type' && key !== 'title' && key !== ID_KEY && !SYNCED_KEY.test(key)));
	const extra = Object.keys(kept).length ? '\n' + stringifyYaml(kept).trimEnd() : '';
	return markdown.slice(0, close) + `\n${ID_KEY}: ${JSON.stringify(draft.id)}` + extra + markdown.slice(close);
}

/**
 * The note for a draft, keeping as much of the note's current text as still says the same:
 * when only the body changed, the front matter stays exactly as the person (or Obsidian's
 * Properties panel) wrote it.
 */
export function updateNote(current: string | null, draft: DraftFields): string {
	if (current !== null) {
		const note = readNote(current);
		const { yaml } = split(current);
		if (yaml !== null && note.id === draft.id.toUpperCase() && sameJSON(withoutBody(note.fields), withoutBody(draft))) {
			const body = trimBody(draft.body);
			return `---\n${yaml}\n---\n` + (body ? '\n' + body + '\n' : '');
		}
	}
	return writeNote(draft, current ?? undefined);
}

const withoutBody = (fields: Omit<DraftFields, 'id'>) => ({ type: fields.type, title: fields.title, meta: fields.meta });

/** Two JSON values say the same, whatever the order of their keys. */
export function sameJSON(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJSON(item, b[index]));
	}
	if (isRecord(a) && isRecord(b)) {
		const keys = Object.keys(a).filter(key => a[key] !== undefined);
		const other = Object.keys(b).filter(key => b[key] !== undefined);
		return keys.length === other.length && keys.every(key => sameJSON(a[key], b[key]));
	}
	return false;
}

/** Whether a note and a draft say the same thing. */
export function sameFields(a: Omit<DraftFields, 'id'>, b: Omit<DraftFields, 'id'>): boolean {
	return a.type === b.type && a.title === b.title && trimBody(a.body) === trimBody(b.body) && sameJSON(a.meta, b.meta);
}
