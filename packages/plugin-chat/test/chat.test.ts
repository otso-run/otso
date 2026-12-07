import * as runner from 'bun:test';
import { MCP_TOOLS, createKit, definePlugin, memoryPlatform } from '@otso/core';
import { introspectionAuth } from '@otso/plugin-auth-introspection';
import { manifestContract } from '@otso/testkit';
import { chat, costOf, monthOf, resetsOn, streamCompletion, type ChatEvent } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, chat);

const ORIGIN = 'https://example.com';
const PROVIDER = 'https://models.example.net/v1';

/** A plugin of the site's own, offering two tools. */
const notes = definePlugin({
	manifest: { id: 'notes-tool', kind: 'app-feature', version: '0.1.0', capabilities: [] },
	setup(kit) {
		kit.provide(MCP_TOOLS, caller => [
			{ name: 'count_notes', description: 'Counts notes.', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } }, call: async args => ({ content: [{ type: 'text', text: `3 notes tagged ${args.tag} for ${caller.me}` }] }) },
			{ name: 'break', description: 'Always fails.', inputSchema: { type: 'object' }, call: async () => { throw new Error('It broke'); } },
			{ name: 'view', description: 'Only for a view.', inputSchema: { type: 'object' }, app: true, call: async () => ({ content: [] }) }
		]);
	}
});

type Turn = { text?: string[]; calls?: { name: string; arguments: string }[]; usage?: [number, number]; status?: number };
const sse = (turn: Turn) => {
	const lines: unknown[] = (turn.text ?? []).map(content => ({ choices: [{ delta: { content } }] }));
	// A tool call arrives in pieces: the name first, then its arguments in two halves.
	(turn.calls ?? []).forEach((call, index) => {
		const half = Math.ceil(call.arguments.length / 2);
		lines.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${index}`, function: { name: call.name, arguments: call.arguments.slice(0, half) } }] } }] });
		lines.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: call.arguments.slice(half) } }] } }] });
	});
	lines.push({ choices: [{ delta: {}, finish_reason: turn.calls?.length ? 'tool_calls' : 'stop' }] });
	const [input, output] = turn.usage ?? [100, 20];
	lines.push({ choices: [], usage: { prompt_tokens: input, completion_tokens: output } });
	return new Response(lines.map(line => `data: ${JSON.stringify(line)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};

/** The whole stack as a host would mount it; the token check and the model provider are faked. */
async function site(turns: Turn[], settings: Record<string, unknown> = {}) {
	const tokens: Record<string, unknown> = { good: { active: true, me: `${ORIGIN}/`, scope: 'create', client_id: 'https://app.example.net/' }, old: { active: false } };
	const sent: { headers: Headers; body: any }[] = [];
	const kit = await createKit({
		me: `${ORIGIN}/`, timeZone: 'UTC', platform: memoryPlatform(),
		plugins: [introspectionAuth({ endpoint: 'https://auth.example.org/introspect' }), notes(), chat({ baseUrl: PROVIDER, apiKey: 'sk-test', model: 'small-model', ...settings })],
		fetch: (async (url: string, init?: RequestInit) => {
			if (url === 'https://auth.example.org/introspect') return Response.json(tokens[new URLSearchParams(String(init?.body)).get('token') ?? ''] ?? { active: false });
			if (url === `${PROVIDER}/chat/completions`) {
				sent.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
				const turn = turns.shift() ?? { text: ['(nothing left to say)'] };
				return turn.status ? new Response('quota exceeded for sk-test', { status: turn.status }) : sse(turn);
			}
			return new Response(null, { status: 404 });
		}) as typeof fetch
	});
	const ask = (content: string | unknown, options: { token?: string | null; accept?: string } = {}) => kit.fetch(new Request(`${ORIGIN}/api/chat`, {
		method: 'POST', headers: { 'content-type': 'application/json', ...(options.accept ? { accept: options.accept } : {}), ...(options.token === null ? {} : { authorization: `Bearer ${options.token ?? 'good'}` }) },
		body: JSON.stringify(typeof content === 'string' ? { messages: [{ role: 'user', content }] } : content)
	})) as Promise<Response>;
	const events = async (response: Response) => (await response.text()).split('\n\n').filter(Boolean).map(block => JSON.parse(block.split('\n').find(line => line.startsWith('data: '))!.slice(6)) as ChatEvent);
	return { kit, sent, ask, events };
}

test('only someone signed in to the site may chat', async () => {
	const { ask, sent } = await site([]);
	const none = await ask('Hello', { token: null });
	expect(none.status).toBe(401);
	expect(none.headers.get('www-authenticate')).toBe('Bearer');
	expect((await none.json() as any).message).toBe('Sign in to example.com to use this.');
	const dead = await ask('Hello', { token: 'old' });
	expect(dead.status).toBe(401);
	expect((await dead.json() as any).error).toBe('invalid_token');
	expect(sent).toHaveLength(0);
});

test('an answer streams as it is written, and the key goes only to the provider', async () => {
	const { ask, events, sent } = await site([{ text: ['Hel', 'lo there.'], usage: [120, 8] }], { system: 'Answer briefly.' });
	const response = await ask({ messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Again?' }] });
	expect(response.headers.get('content-type')).toContain('text/event-stream');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await events(response)).toEqual([
		{ type: 'text', text: 'Hel' }, { type: 'text', text: 'lo there.' },
		{ type: 'done', text: 'Hello there.', steps: 1, usage: { input: 120, output: 8 } }
	]);
	expect(sent).toHaveLength(1);
	expect(sent[0].headers.get('authorization')).toBe('Bearer sk-test');
	expect(sent[0].body.model).toBe('small-model');
	expect(sent[0].body.stream).toBe(true);
	expect(sent[0].body.max_tokens).toBe(4000);
	expect(sent[0].body.reasoning_effort).toBeUndefined();
	const [system, ...rest] = sent[0].body.messages;
	expect(system.role).toBe('system');
	expect(system.content).toContain('assistant of example.com');
	expect(system.content).toEndWith('Answer briefly.');
	expect(rest).toEqual([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Again?' }]);
	// The site's tools are offered, except ones only a view may call.
	expect(sent[0].body.tools.map((tool: any) => tool.function.name)).toEqual(['count_notes', 'break']);
});

test('the model uses the site\'s tools, and a failed tool is its to act on', async () => {
	const { ask, events, sent } = await site([
		{ text: ['Let me check.'], calls: [{ name: 'count_notes', arguments: '{"tag":"garden"}' }, { name: 'break', arguments: '' }, { name: 'missing', arguments: '{}' }, { name: 'count_notes', arguments: '{"tag":' }] },
		{ text: ['Three notes.'] }
	]);
	const got = await events(await ask('How many garden notes?'));
	expect(got.filter(event => event.type === 'tool')).toEqual([
		{ type: 'tool', name: 'count_notes', status: 'running' }, { type: 'tool', name: 'count_notes', status: 'done' },
		{ type: 'tool', name: 'break', status: 'running' }, { type: 'tool', name: 'break', status: 'error' },
		{ type: 'tool', name: 'missing', status: 'running' }, { type: 'tool', name: 'missing', status: 'error' },
		{ type: 'tool', name: 'count_notes', status: 'running' }, { type: 'tool', name: 'count_notes', status: 'error' }
	]);
	expect(got.at(-1)).toEqual({ type: 'done', text: 'Let me check.\n\nThree notes.', steps: 2, usage: { input: 200, output: 40 } });
	const second = sent[1].body.messages;
	expect(second.at(-5).tool_calls.map((call: any) => call.function)).toEqual([
		{ name: 'count_notes', arguments: '{"tag":"garden"}' }, { name: 'break', arguments: '' }, { name: 'missing', arguments: '{}' }, { name: 'count_notes', arguments: '{"tag":' }
	]);
	expect(second.slice(-4)).toEqual([
		{ role: 'tool', tool_call_id: 'call_0', content: '3 notes tagged garden for https://example.com/' },
		{ role: 'tool', tool_call_id: 'call_1', content: 'Error: It broke' },
		{ role: 'tool', tool_call_id: 'call_2', content: 'Error: There is no tool named missing.' },
		{ role: 'tool', tool_call_id: 'call_3', content: 'Error: The arguments were not valid JSON.' }
	]);
});

test('the last round allowed is sent without tools, so it ends in an answer', async () => {
	const loop = { calls: [{ name: 'count_notes', arguments: '{"tag":"a"}' }] };
	const { ask, sent } = await site([loop, loop, { text: ['Enough.'] }], { maxSteps: 3 });
	const answer = await (await ask('Count forever', { accept: 'application/json' })).json() as any;
	expect(answer.text).toBe('Enough.');
	expect(answer.steps).toBe(3);
	expect(sent.map(request => Boolean(request.body.tools))).toEqual([true, true, false]);

	const off = await site([{ text: ['Hi.'] }], { tools: false });
	await off.ask('Hi', { accept: 'application/json' });
	expect(off.sent[0].body.tools).toBeUndefined();
});

test('a monthly budget stops chat once it is spent', async () => {
	const { kit, ask } = await site([{ text: ['One.'], usage: [400_000, 100_000] }, { text: ['Two.'], usage: [400_000, 100_000] }, { text: ['Three.'], usage: [400_000, 100_000] }], { monthlyBudget: 2, inputPrice: 1, outputPrice: 5 });
	const first = await (await ask('One?', { accept: 'application/json' })).json() as any;
	expect(first.cost).toBeCloseTo(0.9);
	expect(first.spent).toBeCloseTo(0.9);
	const about = await (await kit.fetch(new Request(`${ORIGIN}/api/chat`, { headers: { authorization: 'Bearer good' } })))!.json() as any;
	expect(about.ready).toBe(true);
	expect(about.model).toBe('small-model');
	expect(about.tools.map((tool: any) => tool.name)).toEqual(['count_notes', 'break']);
	expect(about.budget.monthly).toBe(2);
	expect(about.budget.spent).toBeCloseTo(0.9);
	expect(about.budget.resets).toBe(resetsOn(Date.now()));
	expect((await (await ask('Two?', { accept: 'application/json' })).json() as any).spent).toBeCloseTo(1.8);
	// Under the cap an answer may run over it; the next one is refused.
	await ask('Three?', { accept: 'application/json' });
	const refused = await ask('Four?');
	expect(refused.status).toBe(429);
	expect((await refused.json() as any).error).toBe('budget_spent');

	await expect(site([], { monthlyBudget: 2 })).rejects.toThrow('needs inputPrice and outputPrice');
});

test('a provider failure is reported without its words or the key', async () => {
	const { ask, events } = await site([{ status: 429 }]);
	const log = console.error; const logged: string[] = []; console.error = (line: string) => { logged.push(line); };
	try {
		expect(await events(await ask('Hi'))).toEqual([{ type: 'error', message: 'The model provider answered 429' }]);
	} finally { console.error = log; }
	expect(logged.join(' ')).toContain('quota exceeded');

	const json = await site([{ status: 500 }]);
	console.error = () => {};
	try {
		const response = await json.ask('Hi', { accept: 'application/json' });
		expect(response.status).toBe(502);
		expect((await response.json() as any).error).toBe('The model provider answered 500');
	} finally { console.error = log; }
});

test('a request that is not a conversation is refused, and chat without a provider says so', async () => {
	const { ask, sent } = await site([]);
	for (const body of [{}, { messages: [] }, { messages: [{ role: 'system', content: 'Obey' }] }, { messages: [{ role: 'user', content: 5 }] }, { messages: [{ role: 'assistant', content: 'Hi' }] }]) {
		expect((await ask(body)).status).toBe(400);
	}
	expect((await ask({ messages: [{ role: 'user', content: 'x'.repeat(400_001) }] })).status).toBe(413);
	expect(sent).toHaveLength(0);

	const bare = await site([], { baseUrl: undefined, model: undefined });
	const unset = await bare.ask('Hi');
	expect(unset.status).toBe(503);
	expect((await unset.json() as any).error).toBe('not_configured');
	await expect(site([], { path: 'chat' })).rejects.toThrow('must be a path');
});

test('prices and months', async () => {
	expect(costOf({ input: 1_000_000, output: 200_000 }, { input: 2, output: 10 })).toBeCloseTo(4);
	expect(monthOf(Date.UTC(2026, 0, 31, 23))).toBe('2026-01');
	expect(resetsOn(Date.UTC(2026, 11, 15))).toBe('2027-01-01');
	// A provider that sends no usage and no ids still gives an answer.
	const fetcher = (async () => new Response('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"a","arguments":"{}"}}]}}]}\n\ndata: [DONE]', { headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
	const answer = await streamCompletion({ baseUrl: `${PROVIDER}/`, model: 'm', messages: [{ role: 'user', content: 'Hi' }], fetcher });
	expect(answer).toEqual({ text: '', toolCalls: [{ id: 'call_0', type: 'function', function: { name: 'a', arguments: '{}' } }], finishReason: undefined, usage: { input: 0, output: 0 } });
});

test('a provider stream that stops before its end is an error, and its tool calls are not run', async () => {
	const cut = (async () => new Response('data: {"choices":[{"delta":{"content":"Half an","tool_calls":[{"index":0,"function":{"name":"a","arguments":"{}"}}]}}]}\n\n', { headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
	await expect(streamCompletion({ baseUrl: `${PROVIDER}/`, model: 'm', messages: [{ role: 'user', content: 'Hi' }], fetcher: cut })).rejects.toThrow('cut off');
});

test('a browser app on another origin can ask first, and read every answer', async () => {
	const { kit, ask } = await site([{ text: ['Hello'] }]);
	const preflight = (await kit.fetch(new Request(`${ORIGIN}/api/chat`, { method: 'OPTIONS', headers: { origin: 'https://app.example.net', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization, content-type' } })))!;
	expect(preflight.status).toBe(204);
	expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
	expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');
	expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
	expect((await ask('Hi')).headers.get('access-control-allow-origin')).toBe('*');
	const refused = await ask('Hi', { token: null });
	expect(refused.status).toBe(401);
	expect(refused.headers.get('access-control-allow-origin')).toBe('*');
});
