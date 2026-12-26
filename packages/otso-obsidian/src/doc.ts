/**
 * A draft's Automerge document, laid out as every Otso writer lays it out (the hub's DraftDoc,
 * Android's DraftDocs): `title` and `body` are collaborative text; `id`, `type` and every
 * string inside `meta` are plain scalar strings; `created` and `modified` are milliseconds;
 * `deleted` is a boolean. Edits touch only what changed: text through `updateText`, so
 * concurrent typing merges character by character, and one meta key at a time, so two devices
 * changing different properties both keep theirs.
 */
import * as Automerge from '@automerge/automerge';
import { SYNCED_KEY, normalise, sameJSON, type DraftFields, type JSONValue } from './note';

export interface DraftDoc {
	id?: string | Automerge.ImmutableString;
	type?: string | Automerge.ImmutableString;
	title?: string | Automerge.ImmutableString;
	body?: string | Automerge.ImmutableString;
	meta?: Record<string, unknown>;
	created?: number;
	modified?: number;
	deleted?: boolean;
	/** When a device posted the draft, in milliseconds. A posted draft stays deleted: nothing brings it back. */
	posted?: number;
}
export type Doc = Automerge.Doc<DraftDoc>;

/** A string field as a JS string: scalar strings read back as ImmutableString objects. */
export const str = (value: unknown): string => (value === undefined || value === null ? '' : String(value));

/**
 * The document's fields, as a note says them. Meta values come back as plain JSON, without what a note has no way
 * to say, such as the empty `social-copy` the phone apps write when a draft has no text of its own for Bluesky or
 * Mastodon. Otherwise reading a note back would look like an edit, and an edit brings a deleted draft back.
 */
export function readDoc(doc: Doc, id: string): DraftFields {
	return {
		id: str(doc.id) || id,
		type: str(doc.type) || 'note',
		title: str(doc.title),
		body: str(doc.body),
		meta: sayable(onePerFile(rawMeta(doc)))
	};
}

const rawMeta = (doc: Doc) => (doc.meta ? JSON.parse(JSON.stringify(doc.meta)) : {}) as Record<string, JSONValue>;

function sayable(meta: Record<string, JSONValue>): Record<string, JSONValue> {
	const said: Record<string, JSONValue> = {};
	for (const [key, value] of Object.entries(meta)) {
		const normalised = SYNCED_KEY.test(key) ? normalise(key, value) : undefined;
		if (normalised !== undefined) said[key] = normalised;
	}
	return said;
}

/**
 * Keeps the first entry for each `file` in lists of pictures. Two devices moving the same picture at the same time
 * each insert it anew, and Automerge keeps both; the next change from here removes the extra one from the document.
 */
function onePerFile(meta: Record<string, JSONValue>): Record<string, JSONValue> {
	for (const [key, value] of Object.entries(meta)) {
		if (!Array.isArray(value) || !value.every(item => isObject(item) && typeof item.file === 'string')) continue;
		const seen = new Set<string>();
		meta[key] = value.filter(item => { const file = (item as JSONObject).file as string; return !seen.has(file) && !!seen.add(file); });
	}
	return meta;
}

/** Strings as scalars, everything else as it is, the way the Android writer stores meta. */
function scalars(value: JSONValue): unknown {
	if (typeof value === 'string') return new Automerge.ImmutableString(value);
	if (Array.isArray(value)) return value.map(scalars);
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scalars(item)]));
	return value;
}

type JSONObject = { [key: string]: JSONValue };
const isObject = (value: unknown): value is JSONObject => !!value && typeof value === 'object' && !Array.isArray(value);

/** The `file` of each entry, when every entry is an object with a distinct one, as in `attachments`. */
function keyed(items: JSONValue[]): string[] | undefined {
	const keys = items.map(item => (isObject(item) && typeof item.file === 'string' ? item.file : undefined));
	if (keys.some(key => key === undefined) || new Set(keys).size !== keys.length) return undefined;
	return keys as string[];
}

/**
 * Sets `parent[key]`, which is now `now` (as plain JSON), to `wanted`. A nested map is changed key by key and a
 * list of pictures entry by entry, in place; anything else gets a new value. So two devices changing different
 * `fields`, or different pictures, at the same time both keep their change.
 */
function assign(parent: any, key: string | number, now: JSONValue | undefined, wanted: JSONValue): void {
	const target = parent[key];
	if (isObject(wanted) && isObject(now) && isObject(target)) {
		for (const key of Object.keys(now)) if (!(key in wanted)) delete target[key];
		for (const [key, value] of Object.entries(wanted)) if (!sameJSON(now[key], value)) assign(target, key, now[key], value);
		return;
	}
	const keys = Array.isArray(wanted) ? keyed(wanted) : undefined;
	if (keys && Array.isArray(wanted) && Array.isArray(now) && Array.isArray(target) && now.length === target.length) {
		const fileAt = (i: number) => (isObject(now[i]) ? (now[i] as JSONObject).file : undefined);
		const seen = new Set<unknown>();
		for (let i = 0; i < now.length; ) {
			const file = fileAt(i);
			if (typeof file === 'string' && keys.includes(file) && !seen.has(file)) { seen.add(file); i++; }
			else { (target as any).deleteAt(i); now.splice(i, 1); }
		}
		keys.forEach((key, i) => {
			if (fileAt(i) === key) { if (!sameJSON(now[i], wanted[i])) assign(target, i, now[i], wanted[i]!); return; }
			const at = now.findIndex((_, j) => j > i && fileAt(j) === key);
			if (at >= 0) { (target as any).deleteAt(at); now.splice(at, 1); }
			(target as any).insertAt(i, scalars(wanted[i]!));
			now.splice(i, 0, wanted[i]!);
		});
		return;
	}
	parent[key] = scalars(wanted);
}

const isText = (value: unknown) => typeof value === 'string';

/**
 * Applies a note's fields to the document as the smallest change that gets there. Returns the
 * same document when nothing differs. A new document gets its id, type and created time in this
 * first change, written by this device, as the hub expects.
 */
export function applyFields(doc: Doc, id: string, fields: Omit<DraftFields, 'id'>, now = Date.now()): Doc {
	const current = readDoc(doc, id);
	const fresh = Automerge.getHeads(doc).length === 0;
	const metaKeys = new Set([...Object.keys(current.meta), ...Object.keys(fields.meta)]);
	const changedMeta = [...metaKeys].filter(key => !sameJSON(current.meta[key], fields.meta[key]));
	const changed = fresh || current.type !== fields.type || current.title !== fields.title || current.body !== fields.body || changedMeta.length > 0;
	if (!changed) return doc;
	// Compared with the document as it is (duplicates included), so writing in place lines up with it.
	const stored = rawMeta(doc);
	return Automerge.change(doc, { message: 'Edit in Obsidian', time: Math.floor(now / 1000) }, draft => {
		if (fresh) {
			draft.id = new Automerge.ImmutableString(id);
			draft.created = now;
		}
		if (fresh || current.type !== fields.type) draft.type = new Automerge.ImmutableString(fields.type);
		for (const key of ['title', 'body'] as const) {
			if (!fresh && current[key] === fields[key]) continue;
			if (isText(doc[key])) Automerge.updateText(draft, [key], fields[key]);
			else draft[key] = fields[key];
		}
		if (!draft.meta) draft.meta = {};
		for (const key of changedMeta) {
			const value = fields.meta[key];
			if (value === undefined) delete draft.meta[key];
			else assign(draft.meta, key, stored[key], value);
		}
		if (doc.deleted === true && !isPosted(doc)) draft.deleted = false;
		draft.modified = now;
	});
}

/** Whether a device posted the draft. */
export function isPosted(doc: Doc): boolean { return typeof doc.posted === 'number' && doc.posted > 0; }

export function heads(doc: Doc): string[] { return Automerge.getHeads(doc); }

export function sameHeads(a: string[], b: string[]): boolean {
	return a.length === b.length && a.every(head => b.includes(head));
}

/** Merges another copy's changes in; Automerge skips the ones it has. */
export function mergeBytes(doc: Doc, bytes: Uint8Array): Doc {
	return Automerge.loadIncremental(doc, bytes);
}

export const load = (bytes: Uint8Array): Doc => Automerge.load<DraftDoc>(bytes);
export const save = (doc: Doc): Uint8Array => Automerge.save(doc);
export const empty = (): Doc => Automerge.init<DraftDoc>();
