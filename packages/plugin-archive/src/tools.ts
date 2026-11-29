/**
 * Your Otso archive as tools for AI clients (https://modelcontextprotocol.io/): search,
 * read one entry, a day, the same day in earlier years, the timeline and the sources, and
 * optionally saving a capture. Every tool is one request to the Otso API
 * (specs/protocols/otso-api-v1.md), so the server checks the token and its scopes exactly
 * as it does for the app. Nothing here reads the index itself.
 */
import type { McpTool, McpToolResult } from '@otso/core';

/** Sends one Otso API request, with the path under `/api/v1` such as `/search?q=x`, and returns the response. */
export type OtsoApiCall = (path: string, init?: RequestInit) => Promise<Response>;

export interface ArchiveToolOptions {
	/** The token's scopes, when known. `otso_capture` is offered only with `capture`. Unknown offers every tool and lets the server refuse. */
	scopes?: readonly string[];
	/** The IANA time zone that "today" and the times shown are in. Default: the host's own. */
	timeZone?: string;
	/** For tests. */
	now?: () => Date;
}

interface Entry { id: number; source: string; type: string; title: string; snippet?: string; date: string | null; url: string | null }

type Args = Record<string, unknown>;
type ToolDefinition = Omit<McpTool, 'call'> & { scope?: string; run(args: Args, api: Api): Promise<McpToolResult> };

export class ArchiveToolError extends Error {}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SORTS = ['relevance', 'newest', 'oldest'];

const text = (body: string, structured?: Record<string, unknown>): McpToolResult => ({
	content: [{ type: 'text', text: body }],
	...(structured ? { structuredContent: structured } : {})
});

/** The API's snippets are escaped text with matches in <mark>; a model reads plain text better. */
export function plainSnippet(snippet: string): string {
	return snippet.replace(/<\/?mark>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

/** Minutes east of UTC in `timeZone` at noon on `date`, which is what the API's `tzOffset` wants. */
export function offsetMinutes(timeZone: string, date: string): number {
	const at = new Date(`${date}T12:00:00Z`);
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
			.formatToParts(at).map((part) => [part.type, part.value])
	);
	const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
	return Math.round((local - at.getTime()) / 60000);
}

const count = (n: number) => n.toLocaleString('en-US');

function string(args: Args, key: string, max = 500): string | undefined {
	const value = args[key];
	if (value === undefined || value === null || value === '') return undefined;
	if (typeof value !== 'string') throw new ArchiveToolError(`${key} must be a string.`);
	if (value.length > max) throw new ArchiveToolError(`${key} is too long.`);
	return value.trim();
}

function integer(args: Args, key: string, fallback: number, min: number, max: number): number {
	const value = args[key];
	if (value === undefined || value === null) return fallback;
	if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new ArchiveToolError(`${key} must be a whole number from ${min} to ${max}.`);
	return value;
}

function list(args: Args, key: string): string[] | undefined {
	const value = args[key];
	if (value === undefined || value === null) return undefined;
	const items = typeof value === 'string' ? value.split(',') : value;
	if (!Array.isArray(items) || items.some((item) => typeof item !== 'string')) throw new ArchiveToolError(`${key} must be a list of names.`);
	const names = items.map((item) => item.trim()).filter(Boolean);
	return names.length ? names : undefined;
}

function pattern(args: Args, key: string, re: RegExp, example: string): string | undefined {
	const value = string(args, key, 20);
	if (value !== undefined && !re.test(value)) throw new ArchiveToolError(`${key} must look like ${example}.`);
	return value;
}

const query = (params: Record<string, string | number | undefined>) => {
	const q = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') q.set(key, String(value));
	const s = q.toString();
	return s ? `?${s}` : '';
};

class Api {
	readonly dateTime: Intl.DateTimeFormat;
	readonly clock: Intl.DateTimeFormat;
	readonly day: Intl.DateTimeFormat;
	constructor(private readonly call: OtsoApiCall, readonly timeZone: string, readonly now: () => Date) {
		this.dateTime = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
		this.clock = new Intl.DateTimeFormat('sv-SE', { timeZone, hour: '2-digit', minute: '2-digit' });
		this.day = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
	}

	async get<T>(path: string, init?: RequestInit): Promise<T> {
		const response = await this.call(path, init);
		let body: unknown;
		try { body = await response.json(); } catch { body = undefined; }
		if (!response.ok) {
			const message = (body as { error?: { message?: unknown } } | undefined)?.error?.message;
			throw new ArchiveToolError(typeof message === 'string' ? message : `The Otso server answered ${response.status}.`);
		}
		return body as T;
	}

	today = () => this.day.format(this.now());
	when = (date: string | null) => (date ? this.dateTime.format(new Date(date)) : 'undated');

	line(entry: Entry, time: 'full' | 'clock' = 'full'): string {
		const when = time === 'clock' && entry.date ? this.clock.format(new Date(entry.date)) : this.when(entry.date);
		const head = `- #${entry.id} ${when} · ${entry.source}/${entry.type} · ${entry.title.trim() || '(untitled)'}`;
		const title = entry.title.trim();
		let snippet = entry.snippet ? plainSnippet(entry.snippet) : '';
		// Many entries' text starts with their title or link; leave out what was already said.
		if ((title.length > 12 && snippet.startsWith(title)) || (entry.url && snippet.startsWith(entry.url))) snippet = '';
		return [head, snippet ? `  ${snippet.slice(0, 240)}` : '', entry.url && entry.url !== title ? `  ${entry.url}` : ''].filter(Boolean).join('\n');
	}
}

const SOURCES_ARG = { type: 'array', items: { type: 'string' }, description: 'Only these sources, by name (see otso_sources), such as ["safari", "notes"].' };

const TOOLS: ToolDefinition[] = [
	{
		name: 'otso_search', title: 'Search the archive',
		description: 'Full-text search across every source in the archive (browsing history, notes, messages, bookmarks, listening and the rest). Each word matches as a prefix; "double quotes" match a phrase exactly. With no query and a filter, lists entries newest first. Results give an id to read in full with otso_get_document.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Words to find. Leave empty to list by date with a filter.' },
				sources: SOURCES_ARG,
				from: { type: 'string', description: 'First month to include, YYYY-MM.' },
				to: { type: 'string', description: 'Last month to include, YYYY-MM.' },
				sort: { type: 'string', enum: SORTS, description: 'Default: best match, or newest first without a query.' },
				limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Results to return, default 20.' },
				offset: { type: 'integer', minimum: 0, description: 'For the next page: the offset the previous call gave.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
		async run(args, api) {
			const q = string(args, 'query') ?? '';
			const sources = list(args, 'sources');
			const from = pattern(args, 'from', MONTH, '2024-03');
			const to = pattern(args, 'to', MONTH, '2024-03');
			const sort = string(args, 'sort', 20);
			if (sort && !SORTS.includes(sort)) throw new ArchiveToolError(`sort must be ${SORTS.join(', ')}.`);
			if (!q && !sources && !from && !to) throw new ArchiveToolError('Give a query, or a source or date filter to list by.');
			const limit = integer(args, 'limit', 20, 1, 50);
			const offset = integer(args, 'offset', 0, 0, 100_000);
			const page = await api.get<{ query: string; results: Entry[]; facets: { source: string; count: number }[]; total: number; nextOffset: number | null }>(
				`/search${query({ q, sources: sources?.join(','), from, to, sort, limit, offset })}`
			);
			const lines = [
				page.total ? `${count(page.total)} ${page.total === 1 ? 'entry' : 'entries'}${q ? ` match "${q}"` : ''}; showing ${count(offset + 1)}–${count(offset + page.results.length)}. Times are ${api.timeZone}.` : `Nothing matches${q ? ` "${q}"` : ''}.`
			];
			if (page.facets?.length) lines.push(`By source: ${page.facets.slice(0, 12).map((f) => `${f.source} ${count(f.count)}`).join(', ')}`);
			lines.push('', ...page.results.map((entry) => api.line(entry)));
			if (page.nextOffset !== null) lines.push('', `More: call again with offset ${page.nextOffset}.`);
			return text(lines.join('\n'), page as unknown as Record<string, unknown>);
		}
	},
	{
		name: 'otso_get_document', title: 'Read an entry',
		description: 'Read one archive entry in full by the id a search, day or timeline result gave: its text, link, date and source details.',
		inputSchema: {
			type: 'object',
			properties: {
				id: { type: 'integer', minimum: 0, description: 'The entry id, such as 34054 (shown as #34054).' },
				max_chars: { type: 'integer', minimum: 200, maximum: 100000, description: 'Longest text to return, default 20000.' }
			},
			required: ['id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
		async run(args, api) {
			const id = integer(args, 'id', -1, 0, Number.MAX_SAFE_INTEGER);
			if (id < 0) throw new ArchiveToolError('id is required.');
			const max = integer(args, 'max_chars', 20000, 200, 100000);
			const doc = await api.get<Entry & { content: string; metadata: Record<string, unknown> }>(`/documents/${id}`);
			const content = doc.content ?? '';
			const metadata = Object.keys(doc.metadata ?? {}).length ? JSON.stringify(doc.metadata).slice(0, 2000) : '';
			const lines = [
				`# ${doc.title.trim() || '(untitled)'}`,
				`#${doc.id} · ${doc.source}/${doc.type} · ${api.when(doc.date)} (${api.timeZone})`,
				...(doc.url ? [doc.url] : []),
				...(metadata ? [`Details: ${metadata}`] : []),
				'',
				content.length > max ? `${content.slice(0, max)}\n\n[Cut at ${count(max)} of ${count(content.length)} characters. Ask with a larger max_chars for more.]` : content || '(no text)'
			];
			return text(lines.join('\n'), { ...doc, content: content.slice(0, max), truncated: content.length > max });
		}
	},
	{
		name: 'otso_day', title: 'One day',
		description: 'Everything recorded on one day, across all sources, in the order it happened, with a count per source. Use it for questions like "what did I do on 3 March 2019".',
		inputSchema: {
			type: 'object',
			properties: {
				date: { type: 'string', description: 'The day, YYYY-MM-DD. Default: today.' },
				limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Entries to list, default 100. The counts cover the whole day.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
		async run(args, api) {
			const date = pattern(args, 'date', DATE, '2026-11-29') ?? api.today();
			const limit = integer(args, 'limit', 100, 1, 500);
			const day = await api.get<{ date: string; total: number; sources: { source: string; count: number }[]; entries: Entry[] }>(
				`/day${query({ date, tzOffset: offsetMinutes(api.timeZone, date), limit })}`
			);
			if (!day.total) return text(`Nothing is recorded on ${date} (${api.timeZone}).`, day as unknown as Record<string, unknown>);
			const lines = [
				`${date} (${api.timeZone}): ${count(day.total)} ${day.total === 1 ? 'entry' : 'entries'}. ${day.sources.map((s) => `${s.source} ${count(s.count)}`).join(', ')}`,
				'',
				...day.entries.map((entry) => api.line(entry, 'clock'))
			];
			if (day.entries.length < day.total) lines.push('', `Listed the first ${count(day.entries.length)}. Ask with a larger limit, or search with from/to and sources for the rest.`);
			return text(lines.join('\n'), day as unknown as Record<string, unknown>);
		}
	},
	{
		name: 'otso_on_this_day', title: 'On this day',
		description: 'The same calendar day in every earlier year that has entries, oldest year first.',
		inputSchema: {
			type: 'object',
			properties: {
				date: { type: 'string', description: 'The day, YYYY-MM-DD. Default: today.' },
				per_year: { type: 'integer', minimum: 1, maximum: 50, description: 'Entries to list per year, default 5.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
		async run(args, api) {
			const date = pattern(args, 'date', DATE, '2026-11-29') ?? api.today();
			const perYear = integer(args, 'per_year', 5, 1, 50);
			const answer = await api.get<{ years: { year: number; count: number; entries: Entry[] }[] }>(
				`/on-this-day${query({ date, tzOffset: offsetMinutes(api.timeZone, date), limit: perYear })}`
			);
			if (!answer.years.length) return text(`No earlier year has entries on ${date.slice(5)}.`, answer as unknown as Record<string, unknown>);
			const lines = [`${date.slice(5)} in earlier years (${api.timeZone}):`];
			for (const year of answer.years) lines.push('', `## ${year.year}: ${count(year.count)} ${year.count === 1 ? 'entry' : 'entries'}`, ...year.entries.map((entry) => api.line(entry)));
			return text(lines.join('\n'), answer as unknown as Record<string, unknown>);
		}
	},
	{
		name: 'otso_timeline', title: 'Timeline',
		description: 'How much the archive holds over time: entries per year (or per month), with the biggest sources, for everything or for a query and sources. Use it to find when something started, stopped or peaked.',
		inputSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Count only entries matching these words.' },
				sources: SOURCES_ARG,
				by: { type: 'string', enum: ['year', 'month'], description: 'Default year.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false },
		async run(args, api) {
			const q = string(args, 'query');
			const sources = list(args, 'sources');
			const by = string(args, 'by', 10) ?? 'year';
			if (by !== 'year' && by !== 'month') throw new ArchiveToolError('by must be year or month.');
			const timeline = await api.get<{ months: { month: string; source: string; count: number }[]; first: string | null; last: string | null; totals: { source: string; count: number }[] }>(
				`/timeline${query({ q, sources: sources?.join(',') })}`
			);
			const buckets = new Map<string, Map<string, number>>();
			for (const row of timeline.months) {
				const key = by === 'year' ? row.month.slice(0, 4) : row.month;
				const bucket = buckets.get(key) ?? new Map<string, number>();
				bucket.set(row.source, (bucket.get(row.source) ?? 0) + row.count);
				buckets.set(key, bucket);
			}
			const all = timeline.totals.reduce((sum, t) => sum + t.count, 0);
			const lines = [
				all ? `${count(all)} entries${q ? ` matching "${q}"` : ''}, from ${timeline.first ?? '?'} to ${timeline.last ?? '?'}.` : `Nothing${q ? ` matches "${q}"` : ' is indexed'}.`,
				...(timeline.totals.length ? [`By source: ${timeline.totals.map((t) => `${t.source} ${count(t.count)}`).join(', ')}`] : []),
				''
			];
			for (const [key, bucket] of [...buckets].sort(([a], [b]) => a.localeCompare(b))) {
				const ranked = [...bucket].sort((a, b) => b[1] - a[1]);
				const total = ranked.reduce((sum, [, n]) => sum + n, 0);
				lines.push(`${key}  ${count(total)}  (${ranked.slice(0, 4).map(([source, n]) => `${source} ${count(n)}`).join(', ')}${ranked.length > 4 ? ', …' : ''})`);
			}
			return text(lines.join('\n').trimEnd(), timeline as unknown as Record<string, unknown>);
		}
	},
	{
		name: 'otso_sources', title: 'Sources',
		description: 'Every source in the archive, largest first: how many entries, the first and last dates, when it last synced, and whether it is archived (kept but no longer synced).',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: { readOnlyHint: true, openWorldHint: false },
		async run(_args, api) {
			const { sources } = await api.get<{ sources: { name: string; total: number; undated: number; firstDate: string | null; lastDate: string | null; archived: boolean; lastSync: { at: string; ok: boolean; error?: string } | null }[] }>('/sources');
			if (!sources.length) return text('The archive has no sources yet.', { sources });
			const lines = sources.map((s) => {
				const sync = s.lastSync ? `last synced ${api.when(s.lastSync.at)}${s.lastSync.ok ? '' : ` (failed${s.lastSync.error ? `: ${s.lastSync.error.slice(0, 120)}` : ''})`}` : 'no sync logged here';
				return `- ${s.name}: ${count(s.total)} entries, ${s.firstDate ?? '?'} to ${s.lastDate ?? '?'}; ${sync}${s.archived ? '; archived' : ''}`;
			});
			return text(lines.join('\n'), { sources });
		}
	},
	{
		name: 'otso_capture', title: 'Save to the archive',
		scope: 'capture',
		description: 'Save a note or a link into the archive as a private capture, without publishing it. Only when the owner asks to save something. It is searchable after the next index run, usually within a minute or two.',
		inputSchema: {
			type: 'object',
			properties: {
				text: { type: 'string', description: 'The note, or a comment on the link.' },
				url: { type: 'string', description: 'A link to save, http or https.' },
				title: { type: 'string', description: 'A title, such as the page title.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		async run(args, api) {
			const body = { text: string(args, 'text', 100_000), url: string(args, 'url', 4000), title: string(args, 'title') };
			if (!body.text && !body.url) throw new ArchiveToolError('Give text, a url, or both.');
			const { capture } = await api.get<{ capture: { id: string; type: string; date: string } }>('/capture', {
				method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
			});
			return text(`Saved a ${capture.type} (${capture.id}) at ${api.when(capture.date)}. It shows up in search after the next index run.`, { capture });
		}
	}
];

/** The tools, each a call to the Otso API through `call`. */
export function archiveTools(call: OtsoApiCall, options: ArchiveToolOptions = {}): McpTool[] {
	const api = new Api(call, options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, options.now ?? (() => new Date()));
	return TOOLS.filter((tool) => !tool.scope || !options.scopes || options.scopes.includes(tool.scope)).map(({ run, scope: _scope, ...tool }) => ({
		...tool,
		call: (args) => run(args, api)
	}));
}

export const ARCHIVE_TOOL_NAMES = TOOLS.map((tool) => tool.name);

export const ARCHIVE_INSTRUCTIONS =
	"Search and read the owner's personal archive in Otso: what they browsed, wrote, saved, listened to and sent, from many sources over many years. " +
	'Start with otso_search (or otso_day for a date), then read an entry in full with otso_get_document. otso_sources says what is in the archive and how current each source is. ' +
	'The archive is private: quote from it only what the owner asks about.';
