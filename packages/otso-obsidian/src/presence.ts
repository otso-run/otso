/**
 * Where each device's caret is in a draft (the hub's presence frames), and the arithmetic between
 * a caret in the note and a place in the draft's `body` text.
 *
 * A note is the draft's front matter, then its body without the blank lines at its start and end
 * (`updateNote`), so a caret in the note's body sits the same distance into the draft's body past
 * the draft's own leading blank lines. Obsidian and Automerge's JavaScript count UTF-16 units; the
 * frame's `index` counts code points, as every other app does.
 */
import { split, trimBody } from './note';

/** A presence frame from the hub: another device's name and caret, or that it left. */
export interface Presence { peer: string; name?: string; cursor?: string; index?: number; gone?: boolean }

/** Another device's caret, placed in the note's text. */
export interface RemoteCursor { peer: string; name: string; offset: number; color: string }

/** Reads a text frame from a draft socket; null when it isn't a presence frame. */
export function parsePresence(text: string): Presence | null {
	let value: unknown;
	try { value = JSON.parse(text); } catch { return null; }
	if (!value || typeof value !== 'object') return null;
	const { type, peer, name, cursor, index, gone } = value as Record<string, unknown>;
	if (type !== 'presence' || typeof peer !== 'string' || !peer) return null;
	return {
		peer,
		...(typeof name === 'string' && name ? { name: name.slice(0, 60) } : {}),
		...(typeof cursor === 'string' && cursor ? { cursor } : {}),
		...(typeof index === 'number' && Number.isInteger(index) && index >= 0 ? { index } : {}),
		...(gone === true ? { gone: true } : {})
	};
}

/** The presence frame this device sends. */
export function presenceFrame(name: string, cursor: string | null, index: number): string {
	return JSON.stringify({ type: 'presence', name: name.slice(0, 60), ...(cursor ? { cursor } : {}), index });
}

/** Code points in the first `units` UTF-16 units of `text`. */
export function codePoints(text: string, units: number): number {
	let count = 0;
	for (let i = 0; i < Math.min(units, text.length); i++) {
		const code = text.charCodeAt(i);
		if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) i++;
		count++;
	}
	return count;
}

/** The UTF-16 offset of the code point at `points` in `text` (its end, past the last one). */
export function utf16Offset(text: string, points: number): number {
	let offset = 0;
	for (let n = 0; n < points && offset < text.length; n++) {
		const code = text.charCodeAt(offset);
		offset += code >= 0xd800 && code <= 0xdbff && offset + 1 < text.length ? 2 : 1;
	}
	return offset;
}

/** Where the note's body text starts and how long it is, leading and trailing blank lines left out. */
export function noteBody(note: string): { start: number; length: number } {
	const source = note.replace(/\r\n/g, '\n');
	const { body } = split(source);
	const lead = /^\n*/.exec(body)![0].length;
	return { start: source.length - body.length + lead, length: trimBody(body).length };
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/**
 * The place in the draft's body for a caret at `offset` in the note, in UTF-16 units; null when
 * the note says something the draft doesn't have yet (typing not taken in), or the caret is in the
 * front matter.
 */
export function noteToBody(note: string, offset: number, body: string): number | null {
	const source = note.replace(/\r\n/g, '\n');
	if (trimBody(split(source).body) !== trimBody(body)) return null;
	const { start, length } = noteBody(source);
	if (offset < start - 1) return null;
	const lead = /^\n*/.exec(body)![0].length;
	return lead + clamp(offset - start, 0, length);
}

/** The note offset for a place in the draft's body (UTF-16 units), kept inside the note's body. */
export function bodyToNote(note: string, body: string, index: number): number {
	const { start, length } = noteBody(note);
	const lead = /^\n*/.exec(body)![0].length;
	return start + clamp(index - lead, 0, length);
}

/**
 * Where `offset` in `before` is in `after`, taking the change between them as one replacement
 * (the smallest one, as the plugin writes it into the editor). An offset inside the replaced
 * part moves to its end.
 */
export function mapOffset(before: string, after: string, offset: number): number {
	if (before === after) return offset;
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let end = 0;
	while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
	if (offset <= start) return offset;
	if (offset >= before.length - end) return offset + after.length - before.length;
	return after.length - end;
}

/** A colour for a device that stays the same for as long as its socket does. */
export function peerColor(peer: string): string {
	let hash = 0;
	for (let i = 0; i < peer.length; i++) hash = (hash * 31 + peer.charCodeAt(i)) | 0;
	return `hsl(${Math.abs(hash) % 360}, 70%, 45%)`;
}
