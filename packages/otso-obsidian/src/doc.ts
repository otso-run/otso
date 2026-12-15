/**
 * A draft's Automerge document, laid out as every Otso writer lays it out (the hub's DraftDoc,
 * Android's DraftDocs): `title` and `body` are collaborative text; `id`, `type` and every
 * string inside `meta` are plain scalar strings; `created` and `modified` are milliseconds;
 * `deleted` is a boolean. Edits touch only what changed: text through `updateText`, so
 * concurrent typing merges character by character, and one meta key at a time, so two devices
 * changing different properties both keep theirs.
 */
import * as Automerge from '@automerge/automerge';
import { sameJSON, type DraftFields, type JSONValue } from './note';

export interface DraftDoc {
	id?: string | Automerge.ImmutableString;
	type?: string | Automerge.ImmutableString;
	title?: string | Automerge.ImmutableString;
	body?: string | Automerge.ImmutableString;
	meta?: Record<string, unknown>;
	created?: number;
	modified?: number;
	deleted?: boolean;
}
export type Doc = Automerge.Doc<DraftDoc>;

/** A string field as a JS string: scalar strings read back as ImmutableString objects. */
export const str = (value: unknown): string => (value === undefined || value === null ? '' : String(value));

/** The document's fields. Meta values come back as plain JSON. */
export function readDoc(doc: Doc, id: string): DraftFields {
	return {
		id: str(doc.id) || id,
		type: str(doc.type) || 'note',
		title: str(doc.title),
		body: str(doc.body),
		meta: (doc.meta ? JSON.parse(JSON.stringify(doc.meta)) : {}) as Record<string, JSONValue>
	};
}

/** Strings as scalars, everything else as it is, the way the Android writer stores meta. */
function scalars(value: JSONValue): unknown {
	if (typeof value === 'string') return new Automerge.ImmutableString(value);
	if (Array.isArray(value)) return value.map(scalars);
	if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scalars(item)]));
	return value;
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
			else draft.meta[key] = scalars(value);
		}
		if (doc.deleted === true) draft.deleted = false;
		draft.modified = now;
	});
}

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
