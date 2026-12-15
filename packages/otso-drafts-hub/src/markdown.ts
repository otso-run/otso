/**
 * A draft as a Markdown file with YAML front matter, written the way the Otso apps write it
 * (DraftExport on iOS, its Android and reMarkable ports), so the GitHub folder reads the same
 * whichever side wrote a file, and the apps' importer reads these snapshots.
 */

export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };

export interface DraftFields {
	id: string;
	type: string;
	title: string;
	body: string;
	/** Every other front matter key, such as tags, slug, fields, legs and attachments. */
	meta: Record<string, JSONValue>;
}

/** A double-quoted YAML string. JSON's string escapes are valid YAML. */
export function quote(value: string): string {
	return JSON.stringify(value);
}

/** Lowercase ASCII letters and digits joined by single hyphens, at most 50 characters. */
export function slug(value: string): string {
	const folded = value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
	let result = '';
	for (const char of folded) {
		if (/^[a-z0-9]$/.test(char)) result += char;
		else if (result && !result.endsWith('-')) result += '-';
		if (result.length >= 50) break;
	}
	return result.replace(/^-+|-+$/g, '');
}

/** Where the draft lives in the folder: named by title only, so edits to the body never move it. */
export function draftPath(draft: Pick<DraftFields, 'id' | 'type' | 'title'>, folder: string): string {
	const prefix = folder.replace(/^\/+|\/+$/g, '');
	const short = draft.id.slice(0, 8).toLowerCase();
	const name = slug(draft.title) || slug(draft.type) || 'draft';
	return (prefix ? prefix + '/' : '') + `${name}-${short}.md`;
}

const text = (value: JSONValue | undefined): string => typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
const strings = (value: JSONValue | undefined): string[] =>
	(Array.isArray(value) ? value.map(text) : text(value).split(',')).map(item => item.trim()).filter(Boolean);
const record = (value: JSONValue | undefined): Record<string, JSONValue> =>
	value && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** Keys written in this order, as the apps do; anything else follows as a JSON value. */
const KNOWN = ['target', 'tags', 'slug', 'published', 'visibility', 'channel', 'location', 'syndicate-to', 'post-status', 'html', 'fields', 'legs', 'attachments', 'edits', 'site'];
const SCALARS = new Set(['target', 'slug', 'published', 'visibility', 'channel', 'location', 'edits', 'site']);

export function toMarkdown(draft: DraftFields): string {
	const lines = ['---', `type: ${slug(draft.type) || 'note'}`];
	const add = (key: string, value: string) => { if (value.trim()) lines.push(`${key}: ${quote(value)}`); };
	add('title', draft.title);
	const meta = draft.meta;
	for (const key of KNOWN) {
		const value = meta[key];
		if (value === undefined || value === null) continue;
		if (SCALARS.has(key)) add(key, text(value));
		else if (key === 'tags' || key === 'syndicate-to') {
			const items = strings(value);
			if (items.length) lines.push(`${key}: [${items.map(quote).join(', ')}]`);
		} else if (key === 'post-status') {
			if (text(value) === 'draft') lines.push('post-status: draft');
		} else if (key === 'html') {
			if (value === true || value === 'true') lines.push('html: true');
		} else if (key === 'fields') {
			const fields = Object.entries(record(value)).map(([name, field]) => [name, text(field)] as const).filter(([, field]) => field).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
			if (fields.length) lines.push('fields:', ...fields.map(([name, field]) => `  ${quote(name)}: ${quote(field)}`));
		} else if (key === 'legs') {
			const legs = (Array.isArray(value) ? value : []).map(record).map(leg =>
				Object.entries(leg).map(([name, field]) => [name, text(field)] as const).filter(([, field]) => field));
			if (legs.length) lines.push('legs:', ...legs.map(leg => `  - {${leg.map(([name, field]) => `${quote(name)}: ${quote(field)}`).join(', ')}}`));
		} else if (key === 'attachments') {
			const attachments = (Array.isArray(value) ? value : []).map(record).filter(item => text(item.file));
			if (attachments.length) lines.push('attachments:');
			for (const item of attachments) {
				lines.push(`  - file: ${quote(text(item.file))}`);
				if (text(item.type)) lines.push(`    type: ${quote(text(item.type))}`);
				if (text(item.alt)) lines.push(`    alt: ${quote(text(item.alt))}`);
				if (text(item.url)) lines.push(`    url: ${quote(text(item.url))}`);
			}
		}
	}
	for (const key of Object.keys(meta).sort()) {
		if (KNOWN.includes(key) || key === 'type' || key === 'title' || !/^[a-z][a-z0-9-]*$/.test(key)) continue;
		const value = meta[key];
		if (value !== undefined && value !== null) lines.push(`${key}: ${JSON.stringify(value)}`);
	}
	lines.push('---');
	const body = draft.body.replace(/^\n+|\n+$/g, '');
	return lines.join('\n') + '\n' + (body ? '\n' + body + '\n' : '');
}
