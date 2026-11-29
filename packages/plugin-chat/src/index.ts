/**
 * An assistant for your site. An app you approve posts a conversation here; the plugin sends
 * it to the model you chose, lets the model use the tools your other plugins offer (the same
 * ones the MCP plugin serves, such as writing and editing posts) and streams the answer back.
 * The provider's key stays on the server, and a monthly spending cap can stop a runaway bill.
 *
 * The conversation is the caller's to keep: each request carries all of it and nothing is
 * stored here but the month's spend.
 */
import { AUTH, MCP_TOOLS, ProtocolError, definePlugin, type McpTool } from '@otso/core';
import { charge, costOf, resetsOn, spent } from './budget';
import { ModelError, streamCompletion, type ModelMessage, type ModelTool, type ModelUsage } from './model';

export * from './model';
export { charge, costOf, monthOf, resetsOn, spent, type Prices } from './budget';

export interface ChatSettings {
	path: string;
	baseUrl?: string;
	apiKey?: string;
	model?: string;
	system?: string;
	reasoningEffort?: string;
	maxTokens: number;
	maxSteps: number;
	tools: boolean;
	monthlyBudget?: number;
	inputPrice?: number;
	outputPrice?: number;
}

export type ChatEvent =
	| { type: 'text'; text: string }
	| { type: 'tool'; name: string; status: 'running' | 'done' | 'error' }
	| { type: 'done'; text: string; steps: number; usage: ModelUsage; cost?: number; spent?: number }
	| { type: 'error'; message: string };

const PATH = /^\/[A-Za-z0-9/_-]+$/;
// The endpoint is authorized by a bearer token and never by cookies, so an approved app in a
// browser on another origin may call it.
const PRIVATE = { 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'WWW-Authenticate' };
const PREFLIGHT = { ...PRIVATE, 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'Authorization, Content-Type, Accept', 'access-control-max-age': '86400' };
const MAX_BODY = 400_000;
const MAX_MESSAGES = 200;
const MAX_TOOL_RESULT = 20_000;

const refuse = (status: number, error: string, message: string, extra: Record<string, string> = {}) =>
	Response.json({ error, message }, { status, headers: { ...PRIVATE, ...extra } });

/** The conversation as sent: turns of plain text from the person and the assistant, oldest first. */
function readMessages(body: unknown): ModelMessage[] | undefined {
	const list = (body as { messages?: unknown } | null)?.messages;
	if (!Array.isArray(list) || !list.length || list.length > MAX_MESSAGES) return undefined;
	const messages: ModelMessage[] = [];
	for (const item of list as { role?: unknown; content?: unknown }[]) {
		if ((item?.role !== 'user' && item?.role !== 'assistant') || typeof item.content !== 'string') return undefined;
		messages.push({ role: item.role, content: item.content });
	}
	return messages.at(-1)?.role === 'user' ? messages : undefined;
}

/** What a tool answered, as words for the model. Pictures are named, not sent. */
const resultText = (result: Awaited<ReturnType<McpTool['call']>>) => {
	const text = result.content.map(part => part.type === 'text' ? part.text : `[${part.mimeType} image]`).join('\n') || (result.structuredContent ? JSON.stringify(result.structuredContent) : '');
	return text.length > MAX_TOOL_RESULT ? `${text.slice(0, MAX_TOOL_RESULT)}\n[cut off: ${text.length - MAX_TOOL_RESULT} more characters]` : text;
};

export const chat = definePlugin<ChatSettings>({
	manifest: {
		id: 'chat', kind: 'endpoint', version: '0.1.0', name: 'Chat',
		description: 'An assistant for your site: answers with a model you choose and can use the tools your other plugins offer, such as writing and editing posts.',
		capabilities: ['blob:state', 'net:*', 'secrets:read'],
		settings: {
			path: { type: 'string', title: 'Endpoint path', default: '/api/chat' },
			baseUrl: { type: 'url', title: 'Model provider', optional: true, description: 'The address of an OpenAI-compatible API, ending in /v1 for most providers. Without it the endpoint answers that chat is not set up.' },
			apiKey: { type: 'secret', title: 'Provider API key', optional: true },
			model: { type: 'string', title: 'Model', optional: true, description: 'The model\'s name as your provider lists it.' },
			system: { type: 'string', title: 'Instructions', optional: true, description: 'What the assistant should know about you and your site, and how you like it to answer.' },
			reasoningEffort: { type: 'string', title: 'Reasoning effort', optional: true, description: 'Sent as reasoning_effort, for providers that take it: low, medium or high.' },
			maxTokens: { type: 'number', title: 'Longest answer, in tokens', default: 4000 },
			maxSteps: { type: 'number', title: 'Most rounds of tool use in one answer', default: 8 },
			tools: { type: 'boolean', title: 'Let the assistant use your site\'s tools', default: true },
			monthlyBudget: { type: 'number', title: 'Monthly budget, US dollars', optional: true, description: 'Chat stops for the month once this is spent. Needs the two prices below.' },
			inputPrice: { type: 'number', title: 'Price per million input tokens, US dollars', optional: true },
			outputPrice: { type: 'number', title: 'Price per million output tokens, US dollars', optional: true }
		},
		provides: { routes: ['/api/chat'], chat: ['openai-compatible', 'tools', 'sse'] }
	},
	setup(kit) {
		const settings = kit.settings;
		const { path, baseUrl, apiKey, model, monthlyBudget } = settings;
		if (!PATH.test(path)) throw new Error('chat path must be a path on your site, such as /api/chat');
		if (monthlyBudget !== undefined && (settings.inputPrice === undefined || settings.outputPrice === undefined)) throw new Error('chat monthlyBudget needs inputPrice and outputPrice, so answers can be priced');
		const prices = settings.inputPrice !== undefined && settings.outputPrice !== undefined ? { input: settings.inputPrice, output: settings.outputPrice } : undefined;
		const maxSteps = Math.max(1, Math.min(30, Math.floor(settings.maxSteps)));
		const host = new URL(kit.origin).host;
		const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => kit.fetch(String(input), init)) as typeof fetch;
		const state = () => kit.blob('state');

		async function caller(request: Request) {
			const authorization = request.headers.get('authorization') ?? '';
			if (!/^Bearer \S+$/i.test(authorization)) return refuse(401, 'unauthorized', `Sign in to ${host} to use this.`, { 'www-authenticate': 'Bearer' });
			const auth = kit.use(AUTH);
			if (!auth) return refuse(503, 'unavailable', 'Chat is not available here.');
			try {
				// Any live token for this site may chat; each tool checks the scope it needs.
				const who = await auth.authorize(new Request(request.url, { headers: { authorization } }), '');
				return { authorization, me: who.me, ...(who.clientId ? { clientId: who.clientId } : {}) };
			} catch (cause) {
				if (cause instanceof ProtocolError && cause.status < 500) return refuse(401, 'invalid_token', 'That sign-in is no longer good.', { 'www-authenticate': 'Bearer error="invalid_token"' });
				return refuse(503, 'unavailable', 'Chat is not available right now.');
			}
		}
		const toolsFor = (who: { authorization: string; me: string; clientId?: string }) =>
			settings.tools ? kit.all(MCP_TOOLS).flatMap(provider => provider(who)).filter(tool => !tool.app) : [];

		// A browser asks before sending the token; the question itself carries none.
		kit.route('OPTIONS', path, async () => new Response(null, { status: 204, headers: PREFLIGHT }));

		/** What an app needs to draw its chat: whether it is set up, the model, the tools, the month's spend. */
		kit.route('GET', path, async request => {
			const who = await caller(request);
			if (who instanceof Response) return who;
			const budget = monthlyBudget !== undefined ? { monthly: monthlyBudget, spent: await spent(state()), resets: resetsOn(Date.now()) } : undefined;
			return Response.json({ ready: Boolean(baseUrl && model), ...(model ? { model } : {}), tools: toolsFor(who).map(tool => ({ name: tool.name, ...(tool.title ? { title: tool.title } : {}), description: tool.description })), ...(budget ? { budget } : {}) }, { headers: PRIVATE });
		});

		/**
		 * `{ "messages": [{ "role": "user", "content": "..." }, ...] }`. Answers as server-sent
		 * events (`text`, `tool`, then `done` or `error`), or as one JSON document when the
		 * request asks for `application/json`.
		 */
		kit.route('POST', path, async request => {
			const who = await caller(request);
			if (who instanceof Response) return who;
			if (!baseUrl || !model) return refuse(503, 'not_configured', 'Chat is not set up yet.');
			const provider = baseUrl, named = model;
			if (Number(request.headers.get('content-length')) > MAX_BODY) return refuse(413, 'too_large', 'That conversation is too long to send.');
			const raw = await request.text().catch(() => '');
			if (raw.length > MAX_BODY) return refuse(413, 'too_large', 'That conversation is too long to send.');
			let body: unknown;
			try { body = JSON.parse(raw); } catch { body = undefined; }
			const asked = readMessages(body);
			if (!asked) return refuse(400, 'invalid_request', 'Send messages: turns with a role of user or assistant and text content, ending with a user turn.');
			if (monthlyBudget !== undefined && (await spent(state())) >= monthlyBudget) return refuse(429, 'budget_spent', `This month's chat budget is spent. It resets on ${resetsOn(Date.now())}.`);

			const tools = toolsFor(who);
			const byName = new Map(tools.map(tool => [tool.name, tool]));
			const offered: ModelTool[] = tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }));
			const system = [`You are the assistant of ${host}, talking with its owner. Today is ${new Date().toISOString().slice(0, 10)}.`, settings.system?.trim()].filter(Boolean).join('\n\n');
			const messages: ModelMessage[] = [{ role: 'system', content: system }, ...asked];

			async function run(emit: (event: ChatEvent) => void, signal?: AbortSignal) {
				const usage: ModelUsage = { input: 0, output: 0 };
				let text = '', steps = 0;
				try {
					for (;;) {
						steps += 1;
						// The last round allowed goes without tools, so it ends in an answer, not "too many steps".
						const last = steps >= maxSteps;
						const answer = await streamCompletion({
							baseUrl: provider, apiKey, model: named, messages, tools: last ? undefined : offered, maxTokens: settings.maxTokens, reasoningEffort: settings.reasoningEffort,
							onText: piece => { text += piece; emit({ type: 'text', text: piece }); }, signal, fetcher
						});
						usage.input += answer.usage.input; usage.output += answer.usage.output;
						if (!answer.toolCalls.length || last) break;
						messages.push({ role: 'assistant', content: answer.text || null, tool_calls: answer.toolCalls });
						for (const call of answer.toolCalls) {
							const name = call.function.name;
							emit({ type: 'tool', name, status: 'running' });
							let content: string, failed = false;
							try {
								const tool = byName.get(name);
								if (!tool) throw new Error(`There is no tool named ${name}.`);
								const args = call.function.arguments.trim() ? JSON.parse(call.function.arguments) : {};
								if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be a JSON object.');
								const result = await tool.call(args as Record<string, unknown>);
								failed = Boolean(result.isError);
								content = resultText(result);
							} catch (cause) {
								// A failed tool is an answer for the model to act on, not the end of the reply.
								failed = true;
								content = cause instanceof SyntaxError ? 'The arguments were not valid JSON.' : cause instanceof Error ? cause.message : 'The tool failed.';
							}
							messages.push({ role: 'tool', tool_call_id: call.id, content: failed ? `Error: ${content}` : content });
							emit({ type: 'tool', name, status: failed ? 'error' : 'done' });
						}
						if (text && !text.endsWith('\n')) { text += '\n\n'; emit({ type: 'text', text: '\n\n' }); }
					}
				} catch (cause) {
					if (cause instanceof ModelError && cause.detail) console.error(`[chat] ${cause.message}: ${cause.detail}`);
					emit({ type: 'error', message: cause instanceof ModelError ? cause.message : 'The answer was cut short.' });
				}
				// What was used is charged whether or not the answer finished.
				const cost = prices ? costOf(usage, prices) : undefined;
				const total = cost !== undefined ? await charge(state(), cost).catch(() => undefined) : undefined;
				return { type: 'done' as const, text, steps, usage, ...(cost !== undefined ? { cost } : {}), ...(total !== undefined ? { spent: total } : {}) };
			}

			const accept = request.headers.get('accept') ?? '';
			if (accept.includes('application/json') && !accept.includes('text/event-stream')) {
				let failure: string | undefined;
				const done = await run(event => { if (event.type === 'error') failure = event.message; });
				return Response.json(failure ? { ...done, error: failure } : done, { status: failure ? 502 : 200, headers: PRIVATE });
			}
			const encoder = new TextEncoder();
			const stop = new AbortController();
			const stream = new ReadableStream<Uint8Array>({
				async start(controller) {
					let failed = false;
					const send = (event: ChatEvent) => { try { controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)); } catch { /* the reader left */ } };
					const done = await run(event => { if (event.type === 'error') failed = true; send(event); }, stop.signal);
					if (!failed) send(done);
					try { controller.close(); } catch { /* already closed */ }
				},
				cancel() { stop.abort(); }
			});
			return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no', ...PRIVATE } });
		});
	}
});
export default chat;
