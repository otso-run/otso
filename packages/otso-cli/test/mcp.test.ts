import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { LOCAL_TOKEN_NAME, localToken, readTokens, revokeTokens } from '../src/core/api-tokens.js';
import { McpHttpClient, mcpStdio, resolveTarget } from '../src/commands/mcp.js';

let dir: string;
const saved = { config: process.env.OTSO_CONFIG_DIR, token: process.env.OTSO_TOKEN, url: process.env.OTSO_URL };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'otso-mcp-'));
  process.env.OTSO_CONFIG_DIR = dir;
  delete process.env.OTSO_TOKEN;
  delete process.env.OTSO_URL;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries({ OTSO_CONFIG_DIR: saved.config, OTSO_TOKEN: saved.token, OTSO_URL: saved.url })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('the local token', () => {
  test('is made once, kept owner-only, and remade after a revoke', async () => {
    const first = await localToken();
    expect(await localToken()).toBe(first);
    expect(statSync(join(dir, 'local-token')).mode & 0o777).toBe(0o600);
    expect(readTokens().map((t) => [t.name, t.scopes])).toEqual([[LOCAL_TOKEN_NAME, ['read']]]);
    await revokeTokens([LOCAL_TOKEN_NAME]);
    const second = await localToken();
    expect(second).not.toBe(first);
    expect(readFileSync(join(dir, 'local-token'), 'utf8').trim()).toBe(second);
    expect(readTokens().length).toBe(1);
  });

  test('is used only for a server on this Mac', async () => {
    expect((await resolveTarget()).server).toBe('http://127.0.0.1:5180');
    await expect(resolveTarget({ url: 'https://my-mac.example.ts.net:5180' })).rejects.toThrow('OTSO_TOKEN');
    process.env.OTSO_TOKEN = 'otso_given';
    expect(await resolveTarget({ url: 'https://my-mac.example.ts.net:5180' })).toEqual({ server: 'https://my-mac.example.ts.net:5180', token: 'otso_given' });
  });
});

describe('the stdio bridge', () => {
  test('forwards each line to /mcp with the token and session, and answers in order', async () => {
    process.env.OTSO_TOKEN = 'otso_given';
    const seen: { url: string; auth: string | null; session: string | null; body: unknown }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const body = JSON.parse(String(init.body));
      seen.push({ url, auth: headers.get('authorization'), session: headers.get('mcp-session-id'), body });
      if (!('id' in body)) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { method: body.method } }, { headers: body.method === 'initialize' ? { 'mcp-session-id': 't.session1234' } : {} });
    }) as typeof fetch;
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter(Boolean)));
    const done = mcpStdio({ url: 'https://my-mac.example.ts.net:5180' }, { input, output, fetch: fake });
    input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n\n');
    input.write('not json\n');
    input.end('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
    await done;
    expect(seen.map((s) => [s.url, s.auth, s.session])).toEqual([
      ['https://my-mac.example.ts.net:5180/mcp', 'Bearer otso_given', null],
      ['https://my-mac.example.ts.net:5180/mcp', 'Bearer otso_given', 't.session1234'],
      ['https://my-mac.example.ts.net:5180/mcp', 'Bearer otso_given', 't.session1234']
    ]);
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { jsonrpc: '2.0', id: 1, result: { method: 'initialize' } },
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { jsonrpc: '2.0', id: 2, result: { method: 'tools/list' } }
    ]);
  });

  test('a server that is down is a JSON-RPC error, not a crash', async () => {
    const client = new McpHttpClient({ server: 'http://127.0.0.1:9', token: 'otso_x' }, (async () => { throw new Error('connection refused'); }) as unknown as typeof fetch);
    await expect(client.request('tools/list')).rejects.toThrow("isn't answering at http://127.0.0.1:9");
  });

  test('a tool that fails throws its own text', async () => {
    const client = new McpHttpClient({ server: 'http://127.0.0.1:5180', token: 'otso_x' }, (async () =>
      Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'from must look like 2024-03.' }], isError: true } })) as unknown as typeof fetch);
    await expect(client.callTool('otso_search', { from: 'March' })).rejects.toThrow('from must look like 2024-03.');
  });
});
