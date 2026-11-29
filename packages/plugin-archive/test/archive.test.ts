import * as runner from 'bun:test';
import { MCP_TOOLS, createKit, memoryPlatform } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { answerMcp } from '@otso/plugin-mcp';
import { archive, archiveTools, offsetMinutes, plainSnippet, type OtsoApiCall } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, archive);

const entry = { id: 7, source: 'pinboard', type: 'bookmark', title: 'Notes on sourdough hydration', snippet: 'tags: <mark>sourdough</mark> &amp; bread', date: '2012-01-30T10:38:08.000Z', url: 'https://example.org/notes' };

/** A fake Otso API that records what it was asked. */
function fakeApi(answers: Record<string, unknown>, status = 200) {
	const seen: { path: string; method: string; body?: string }[] = [];
	const call: OtsoApiCall = async (path, init = {}) => {
		seen.push({ path, method: init.method ?? 'GET', ...(init.body ? { body: String(init.body) } : {}) });
		const route = path.split('?')[0];
		return Response.json(answers[route] ?? { error: { code: 'not_found', message: 'No entry has this id.' } }, { status: answers[route] ? status : 404 });
	};
	return { call, seen };
}

const now = () => new Date('2026-11-29T15:00:00Z');
const server = (call: OtsoApiCall, scopes?: string[]) => ({ name: 'otso', version: '0', tools: archiveTools(call, { timeZone: 'America/New_York', now, ...(scopes ? { scopes } : {}) }) });
const callTool = async (call: OtsoApiCall, name: string, args: Record<string, unknown>, scopes?: string[]) =>
	(await answerMcp(server(call, scopes), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as { result: { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> } };

test('lists capture only for a token with the capture scope', async () => {
	const names = (scopes?: string[]) => archiveTools(fakeApi({}).call, { scopes }).map((tool) => tool.name);
	expect(names(['read'])).not.toContain('otso_capture');
	expect(names(['read', 'capture'])).toContain('otso_capture');
	expect(names()).toContain('otso_capture');
	expect(names(['read'])).toEqual(['otso_search', 'otso_get_document', 'otso_day', 'otso_on_this_day', 'otso_timeline', 'otso_sources']);
});

test('search sends the filters and answers in readable text with local times', async () => {
	const api = fakeApi({ '/search': { query: 'sourdough', results: [entry], facets: [{ source: 'pinboard', count: 1 }], total: 31, nextOffset: 20 } });
	const { result } = await callTool(api.call, 'otso_search', { query: 'sourdough', sources: ['pinboard', 'notes'], from: '2012-01', limit: 20 });
	expect(api.seen[0].path).toBe('/search?q=sourdough&sources=pinboard%2Cnotes&from=2012-01&limit=20&offset=0');
	const body = result.content[0].text;
	expect(body).toContain('31 entries match "sourdough"');
	expect(body).toContain('- #7 2012-01-30 05:38 · pinboard/bookmark · Notes on sourdough hydration');
	expect(body).toContain('tags: sourdough & bread');
	expect(body).toContain('offset 20');
	expect(result.structuredContent?.total).toBe(31);
});

test('a bad argument or an API error is the tool answer, marked as an error', async () => {
	const api = fakeApi({});
	expect((await callTool(api.call, 'otso_search', {})).result.isError).toBe(true);
	expect((await callTool(api.call, 'otso_search', { query: 'x', from: 'March' })).result.content[0].text).toContain('from must look like 2024-03');
	const missing = await callTool(api.call, 'otso_get_document', { id: 99 });
	expect(missing.result).toMatchObject({ isError: true, content: [{ text: 'No entry has this id.' }] });
	const forbidden = fakeApi({ '/capture': { error: { code: 'forbidden', message: 'This token doesn\'t have the "capture" scope.' } } }, 403);
	expect((await callTool(forbidden.call, 'otso_capture', { text: 'hi' })).result.content[0].text).toContain('capture');
});

test('a day and on this day send the date and that day\'s offset in the chosen time zone', async () => {
	const api = fakeApi({
		'/day': { date: '2019-07-04', total: 3, sources: [{ source: 'lastfm', count: 2 }, { source: 'safari', count: 1 }], entries: [entry] },
		'/on-this-day': { years: [{ year: 2012, count: 1, entries: [entry] }] }
	});
	const day = await callTool(api.call, 'otso_day', { date: '2019-07-04', limit: 1 });
	expect(api.seen[0].path).toBe('/day?date=2019-07-04&tzOffset=-240&limit=1');
	expect(day.result.content[0].text).toContain('3 entries. lastfm 2, safari 1');
	expect(day.result.content[0].text).toContain('Listed the first 1');
	await callTool(api.call, 'otso_on_this_day', {});
	expect(api.seen[1].path).toBe('/on-this-day?date=2026-11-29&tzOffset=-300&limit=5');
});

test('the timeline adds months up into years', async () => {
	const api = fakeApi({ '/timeline': { months: [{ month: '2024-01', source: 'safari', count: 5 }, { month: '2024-02', source: 'lastfm', count: 7 }, { month: '2025-01', source: 'safari', count: 1 }], first: '2024-01', last: '2025-01', totals: [{ source: 'lastfm', count: 7 }, { source: 'safari', count: 6 }] } });
	const body = (await callTool(api.call, 'otso_timeline', {})).result.content[0].text;
	expect(body).toContain('13 entries, from 2024-01 to 2025-01');
	expect(body).toContain('2024  12  (lastfm 7, safari 5)');
	expect(body).toContain('2025  1  (safari 1)');
});

test('capture posts JSON', async () => {
	const api = fakeApi({ '/capture': { capture: { id: 'abc', type: 'note', date: '2026-11-29T15:00:00Z' } } });
	const { result } = await callTool(api.call, 'otso_capture', { text: 'Try 75% hydration' }, ['read', 'capture']);
	expect(api.seen[0]).toEqual({ path: '/capture', method: 'POST', body: JSON.stringify({ text: 'Try 75% hydration' }) });
	expect(result.content[0].text).toContain('Saved a note (abc) at 2026-11-29 10:00');
});

test('helpers', () => {
	expect(plainSnippet('a <mark>b</mark> &lt;c&gt; &amp;amp;')).toBe('a b <c> &amp;');
	expect(offsetMinutes('America/New_York', '2026-07-01')).toBe(-240);
	expect(offsetMinutes('Asia/Kolkata', '2026-07-01')).toBe(330);
	expect(offsetMinutes('UTC', '2026-07-01')).toBe(0);
});

test('as a plugin, offers the tools with its own token to the server it names', async () => {
	const seen: { url: string; authorization: string | null }[] = [];
	const kit = await createKit({
		me: 'https://example.com/', platform: memoryPlatform(), plugins: [archive({ server: 'https://otso.example.net:5180', token: 'otso_test', timeZone: 'UTC' })],
		fetch: (async (url: string, init: RequestInit) => { seen.push({ url, authorization: new Headers(init.headers).get('authorization') }); return Response.json({ sources: [] }); }) as typeof fetch
	});
	const tools = kit.all(MCP_TOOLS).flatMap((provider) => provider({ authorization: 'Bearer caller', me: 'https://example.com/' }));
	const result = await tools.find((tool) => tool.name === 'otso_sources')!.call({});
	expect(result.content[0]).toEqual({ type: 'text', text: 'The archive has no sources yet.' });
	expect(seen).toEqual([{ url: 'https://otso.example.net:5180/api/v1/sources', authorization: 'Bearer otso_test' }]);
	await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [archive({ server: 'http://otso.example.net', token: 'x' })] })).rejects.toThrow('must be https');
});
