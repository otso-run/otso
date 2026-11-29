/**
 * One streamed completion from a provider that speaks the OpenAI chat completions API,
 * which most model hosts and gateways do. Text is passed to `onText` as it arrives; tool
 * calls come in pieces across chunks and are gathered.
 */

export interface ModelToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export type ModelMessage =
	| { role: 'system' | 'user'; content: string }
	| { role: 'assistant'; content: string | null; tool_calls?: ModelToolCall[] }
	| { role: 'tool'; tool_call_id: string; content: string };
export interface ModelTool { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }

export interface ModelUsage { input: number; output: number }
export interface Completion { text: string; toolCalls: ModelToolCall[]; finishReason?: string; usage: ModelUsage }

/** `message` is safe to show the person chatting; `detail` is for the server log only. */
export class ModelError extends Error {
	constructor(message: string, public readonly detail = '') { super(message); this.name = 'ModelError'; }
}

export interface CompletionRequest {
	baseUrl: string;
	apiKey?: string;
	model: string;
	messages: ModelMessage[];
	tools?: ModelTool[];
	maxTokens?: number;
	reasoningEffort?: string;
	onText?: (text: string) => void;
	signal?: AbortSignal;
	fetcher?: typeof fetch;
}

type Chunk = {
	choices?: { delta?: { content?: string | null; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
	usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
	error?: { message?: string };
};

export async function streamCompletion(options: CompletionRequest): Promise<Completion> {
	const response = await (options.fetcher ?? fetch)(`${options.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
		method: 'POST',
		headers: { ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}), 'content-type': 'application/json', accept: 'text/event-stream' },
		body: JSON.stringify({
			model: options.model, stream: true, stream_options: { include_usage: true }, messages: options.messages,
			max_tokens: options.maxTokens ?? 4000,
			...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
			...(options.tools?.length ? { tools: options.tools, tool_choice: 'auto' } : {})
		}),
		signal: options.signal
	});
	if (!response.ok || !response.body) {
		const detail = await response.text().catch(() => '');
		// Never echo the request (it carries the key); only the status and the provider's short reason.
		throw new ModelError(`The model provider answered ${response.status}`, detail.slice(0, 300));
	}
	const decoder = new TextDecoder();
	const calls = new Map<number, ModelToolCall>();
	const usage: ModelUsage = { input: 0, output: 0 };
	let text = '', buffered = '', finishReason: string | undefined, ended = false;
	const handle = (line: string) => {
		if (!line.startsWith('data:')) return;
		const data = line.slice(5).trim();
		if (data === '[DONE]') ended = true;
		if (!data || data === '[DONE]') return;
		let chunk: Chunk;
		try { chunk = JSON.parse(data); } catch { return; }
		if (chunk.error) throw new ModelError('The model stopped with an error', String(chunk.error.message ?? '').slice(0, 300));
		if (chunk.usage) { usage.input = Number(chunk.usage.prompt_tokens) || 0; usage.output = Number(chunk.usage.completion_tokens) || 0; }
		const choice = chunk.choices?.[0];
		if (!choice) return;
		if (choice.finish_reason) finishReason = choice.finish_reason;
		const delta = choice.delta;
		if (delta?.content) { text += delta.content; options.onText?.(delta.content); }
		for (const part of delta?.tool_calls ?? []) {
			const call = calls.get(part.index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
			if (part.id) call.id = part.id;
			if (part.function?.name) call.function.name += part.function.name;
			if (part.function?.arguments) call.function.arguments += part.function.arguments;
			calls.set(part.index, call);
		}
	};
	for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
		buffered += decoder.decode(chunk, { stream: true });
		const lines = buffered.split('\n');
		buffered = lines.pop() ?? '';
		for (const line of lines) handle(line.trim());
	}
	if (buffered.trim()) handle(buffered.trim());
	// A connection closed early looks like a short answer: without an ending, it is not one to act on.
	if (!ended && !finishReason) throw new ModelError('The model’s answer was cut off', 'The stream ended without a finish reason or [DONE]');
	const toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([index, call]) => ({ ...call, id: call.id || `call_${index}` })).filter(call => call.function.name);
	return { text, toolCalls, finishReason, usage };
}
