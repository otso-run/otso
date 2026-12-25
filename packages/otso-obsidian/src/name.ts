/**
 * What a draft's note is called: its title, else its slug, else the first words of its text, else
 * the kind of post. The draft is tied to the note by `otso-id`, so the name can change freely; a
 * name the person gave the note themselves is never changed.
 */
import type { DraftFields } from './note';

type Named = Pick<DraftFields, 'type' | 'title' | 'body' | 'meta'>;

const LONGEST = 50;
const FIRST_WORDS = 6;

/** Lowercase words joined by hyphens, in any script, cut between words. */
function words(value: string, most = Infinity): string {
	const plain = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase().replace(/['’]/g, '');
	let name = '';
	for (const word of plain.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).slice(0, most)) {
		if (name && name.length + 1 + word.length > LONGEST) break;
		name += (name ? '-' : '') + word;
	}
	return [...name].slice(0, LONGEST).join('');
}

/** The first words a reader would see: no pictures, comments, addresses or HTML tags. */
function firstWords(body: string): string {
	const text = body
		.replace(/%%[\s\S]*?%%/g, '').replace(/<!--[\s\S]*?-->/g, '')
		.replace(/!\[\[[^\]]*\]\]/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
		.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/https?:\/\/\S+/g, '')
		.replace(/^\s*[-*+] \[[ x]\] /gim, '');
	for (const line of text.split('\n')) {
		const name = words(line, FIRST_WORDS);
		if (name) return name;
	}
	return '';
}

/** The title's or slug's name, which holds still while the text is being written. */
export function givenName(draft: Named): string {
	return words(draft.title) || (typeof draft.meta.slug === 'string' ? words(draft.meta.slug) : '');
}

/** Names Windows keeps for devices, which no file can have. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

export function noteName(draft: Named): string {
	const name = givenName(draft) || firstWords(draft.body) || words(draft.type) || 'draft';
	return RESERVED.test(name) ? `${name}-post` : name;
}

/** `name`, or `name-2` and so on when a note in the folder has it. Case doesn't tell files apart on a Mac. */
export function freeName(name: string, taken: Iterable<string>): string {
	const used = new Set([...taken].map(item => item.toLowerCase()));
	let free = name;
	for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name}-${n}`;
	return free;
}

/**
 * The name a note should get now, or null to leave it. Only names Otso gave are changed: the one
 * it remembers giving (`given`), or one that ends in the draft's short id, as notes were named before.
 */
export function betterName(current: string, id: string, draft: Named, given: string | undefined): string | null {
	const short = `-${id.slice(0, 8).toLowerCase()}`;
	const old = current.toLowerCase().endsWith(short) || current.toLowerCase().includes(short + '-');
	if (current !== given && !old) return null;
	const name = noteName(draft);
	if (current === name || (current.startsWith(name + '-') && /^\d+$/.test(current.slice(name.length + 1)))) return null;
	return name;
}

/** A path's folder and its file name without `.md`. */
export function pathParts(path: string): { folder: string; name: string } {
	const cut = path.lastIndexOf('/');
	return { folder: cut < 0 ? '' : path.slice(0, cut), name: path.slice(cut + 1).replace(/\.md$/, '') };
}

/** The names of the notes directly in `folder`. */
export function namesIn(folder: string, paths: string[]): string[] {
	return paths.map(pathParts).filter(item => item.folder === folder).map(item => item.name);
}
