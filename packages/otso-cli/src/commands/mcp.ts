import { createInterface } from 'node:readline';
import { createToken, localToken, type Scope } from '../core/api-tokens.js';
import { readSettings } from '../core/paths.js';
import { normalizeServerUrl, parseScopes } from './pair.js';

/**
 * Otso's archive tools from the command line. Otso Search serves them at /mcp (see
 * packages/plugin-archive); this file is a client of that endpoint:
 *   otso mcp            an MCP server on stdin/stdout, for AI clients that start a command
 *   otso mcp token      a token and the setup for Claude Code, Claude Desktop and others
 *   otso search, otso day   the same tools, printed in the terminal
 */

export const DEFAULT_SERVER = 'http://127.0.0.1:5180';
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export interface Target {
  server: string;
  token: string;
}

/** Where to reach Otso Search, and with which token: --url and OTSO_TOKEN, or this Mac's own server and token. */
export async function resolveTarget(opts: { url?: string } = {}): Promise<Target> {
  const server = normalizeServerUrl(opts.url ?? process.env.OTSO_URL ?? DEFAULT_SERVER);
  const token = process.env.OTSO_TOKEN?.trim();
  if (token) return { server, token };
  if (!LOCAL.test(server)) {
    throw new Error(`Set OTSO_TOKEN to reach ${server}. Make one on the Mac that runs Otso Search with: otso mcp token`);
  }
  return { server, token: await localToken() };
}

type Json = Record<string, unknown>;

/** Posts JSON-RPC messages to <server>/mcp, keeping the session id the server gives. */
export class McpHttpClient {
  private session: string | null = null;
  private nextId = 1;
  constructor(
    readonly target: Target,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  /** One message or batch; null when the server has nothing to say (a notification). */
  async send(message: unknown): Promise<unknown | null> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.target.server}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.target.token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(this.session ? { 'mcp-session-id': this.session } : {})
        },
        body: JSON.stringify(message)
      });
    } catch (err) {
      throw new Error(`Otso Search isn't answering at ${this.target.server} (${(err as Error).message}). Is it running?`);
    }
    this.session = response.headers.get('mcp-session-id') ?? this.session;
    if (response.status === 202) return null;
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`Otso Search answered ${response.status} without JSON${response.status === 404 ? ': update it to a version with /mcp' : ''}.`);
    }
    if (!response.ok && !(body as Json)?.jsonrpc) throw new Error(`Otso Search answered ${response.status}.`);
    return body;
  }

  async request(method: string, params?: Json): Promise<Json> {
    const answer = (await this.send({ jsonrpc: '2.0', id: this.nextId++, method, ...(params ? { params } : {}) })) as Json | null;
    const error = answer?.error as { message?: string } | undefined;
    if (error) throw new Error(error.message ?? 'The MCP request failed.');
    return (answer?.result ?? {}) as Json;
  }

  /** A tool's text answer; throws with its text when the tool says it failed. */
  async callTool(name: string, args: Json): Promise<string> {
    const result = (await this.request('tools/call', { name, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
    const text = (result.content ?? []).map((c) => c.text ?? '').join('\n');
    if (result.isError) throw new Error(text || 'The tool failed.');
    return text;
  }
}

/**
 * The stdio transport: one JSON-RPC message per line in, one per line out, answered in
 * order. Only JSON-RPC goes to stdout; anything for a person goes to stderr.
 */
export async function mcpStdio(opts: { url?: string }, io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; fetch?: typeof fetch } = {}) {
  const output = io.output ?? process.stdout;
  const target = await resolveTarget(opts);
  const client = new McpHttpClient(target, io.fetch);
  const lines = createInterface({ input: io.input ?? process.stdin, crlfDelay: Infinity });
  let queue = Promise.resolve();
  const write = (message: unknown) => output.write(JSON.stringify(message) + '\n');
  for await (const line of lines) {
    if (!line.trim()) continue;
    queue = queue.then(async () => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      try {
        const answer = await client.send(message);
        if (answer !== null) write(answer);
      } catch (err) {
        const ids = (Array.isArray(message) ? message : [message]).filter((m) => m && typeof m === 'object' && 'id' in m).map((m) => (m as Json).id);
        for (const id of ids) write({ jsonrpc: '2.0', id, error: { code: -32603, message: (err as Error).message } });
        console.error(`[otso mcp] ${(err as Error).message}`);
      }
    });
  }
  await queue;
}

/** A token for an AI client, and how to set the client up with it. */
export async function mcpTokenCommand(opts: { name?: string; scopes?: string; url?: string }) {
  const scopes: Scope[] = opts.scopes ? parseScopes(opts.scopes) : ['read'];
  const name = (opts.name ?? 'AI client').trim().slice(0, 60) || 'AI client';
  const remote = normalizeServerUrl(opts.url ?? readSettings().searchUrl ?? 'https://my-mac.example.ts.net:5180');
  const { token, entry } = await createToken(name, scopes);
  const bin = process.argv[1];
  const bun = (typeof Bun !== "undefined" && Bun.which("bun")) || process.execPath;
  console.log(`Made token ${entry.id} "${name}" (${scopes.join(', ')}). It isn't shown again:\n\n  ${token}\n`);
  console.log(`Claude Code, straight to Otso Search over HTTP (this Mac or any device on your network):\n`);
  console.log(`  claude mcp add --scope user --transport http otso ${remote}/mcp --header "Authorization: Bearer ${token}"\n`);
  console.log(`Claude Desktop or any client that starts a command (in claude_desktop_config.json, under "mcpServers"):\n`);
  console.log(
    JSON.stringify({ otso: { command: bun, args: [bin, 'mcp', '--url', remote], env: { OTSO_TOKEN: token } } }, null, 2)
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n')
  );
  console.log(`\nOn another Mac, use the paths of its own otso checkout and bun. On this Mac a command-based client needs no token: ${bun} ${bin} mcp`);
  console.log(`Revoke it with: otso tokens revoke ${entry.id}`);
}

async function runTool(name: string, args: Json, opts: { url?: string }) {
  try {
    const client = new McpHttpClient(await resolveTarget(opts));
    console.log(await client.callTool(name, args));
  } catch (err) {
    console.error(`✗ ${(err as Error).message}`);
    process.exit(1);
  }
}

const list = (raw?: string) => (raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const int = (raw?: string) => (raw === undefined ? undefined : Number(raw));

export async function searchCommand(words: string[], opts: { sources?: string; from?: string; to?: string; sort?: string; limit?: string; offset?: string; url?: string }) {
  const args: Json = { query: words.join(' ') };
  for (const [key, value] of Object.entries({ sources: list(opts.sources), from: opts.from, to: opts.to, sort: opts.sort, limit: int(opts.limit), offset: int(opts.offset) })) {
    if (value !== undefined) args[key] = value;
  }
  await runTool('otso_search', args, opts);
}

export async function dayCommand(date: string | undefined, opts: { limit?: string; url?: string }) {
  const args: Json = {};
  if (date) args.date = date;
  if (opts.limit) args.limit = Number(opts.limit);
  await runTool('otso_day', args, opts);
}
