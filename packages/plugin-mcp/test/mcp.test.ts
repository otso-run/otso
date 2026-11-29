import * as runner from 'bun:test';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCP_TOOLS, createKit, definePlugin, memoryPlatform } from '@otso/core';
import { introspectionAuth } from '@otso/plugin-auth-introspection';
import { fitList, micropub } from '@otso/plugin-micropub';
import { markdownPreset } from '@otso/plugin-preset-markdown';
import { filesStore } from '@otso/plugin-store-files';
import { manifestContract } from '@otso/testkit';
import { MCP_VERSIONS, mcp } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, mcp);

const ORIGIN = 'https://example.com';

/** A plugin of the site's own, offering one tool. */
const echo = definePlugin({
	manifest: { id: 'echo-tool', kind: 'app-feature', version: '0.1.0', capabilities: [] },
	setup(kit) {
		kit.provide(MCP_TOOLS, caller => [{
			name: 'whoami', description: 'Says who is calling.', inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			call: async args => { if (args.fail) throw new Error('It broke'); return { content: [{ type: 'text', text: `${caller.me} via ${caller.clientId ?? 'unknown'}` }] }; }
		}]);
	}
});

/** The whole stack as a host would mount it: only the token check leaves the kit, and it is faked. */
async function site(scope = 'create update', settings: Record<string, unknown> = {}) {
	const dir = await mkdtemp(join(tmpdir(), 'otso-mcp-'));
	const tokens: Record<string, unknown> = { good: { active: true, me: `${ORIGIN}/`, scope, client_id: 'https://client.example.net/' }, old: { active: false } };
	const kit = await createKit({
		me: `${ORIGIN}/`, timeZone: 'UTC', platform: memoryPlatform(),
		plugins: [markdownPreset(), introspectionAuth({ endpoint: 'https://auth.example.org/introspect' }), filesStore({ dir }), micropub(), echo(), mcp(settings)],
		fetch: (async (url: string, init?: RequestInit) => url === 'https://auth.example.org/introspect' ? Response.json(tokens[new URLSearchParams(String(init?.body)).get('token') ?? ''] ?? { active: false }) : new Response(null, { status: 404 })) as typeof fetch
	});
	let id = 0;
	const post = (body: unknown, token: string | null = 'good', path = '/mcp') => kit.fetch(new Request(ORIGIN + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })) as Promise<Response>;
	const rpc = async (method: string, params?: Record<string, unknown>, token?: string | null) => (await (await post({ jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) }, token)).json()) as any;
	const tool = async (name: string, args: Record<string, unknown> = {}) => (await rpc('tools/call', { name, arguments: args })).result as { content: { type?: string; text: string }[]; isError?: boolean };
	return { kit, dir, post, rpc, tool };
}

test('a client without a token is told where to sign in, and a dead token is refused', async () => {
	const { kit, post } = await site();
	const none = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, null);
	expect(none.status).toBe(401);
	expect(none.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
	expect(none.headers.get('access-control-expose-headers')).toContain('WWW-Authenticate');
	expect((await none.json() as any).error.message).toBe('Sign in to example.com to use this.');
	const dead = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'old');
	expect(dead.status).toBe(401);
	expect(dead.headers.get('www-authenticate')).toContain('error="invalid_token"');

	const metadata = await (await kit.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`)))!.json();
	expect(metadata).toEqual({ resource: `${ORIGIN}/mcp`, authorization_servers: [`${ORIGIN}/`], scopes_supported: ['read', 'create', 'update', 'delete', 'draft', 'media'], bearer_methods_supported: ['header'], resource_name: 'example.com' });
	expect((await kit.fetch(new Request(`${ORIGIN}/mcp`, { method: 'OPTIONS' })))!.status).toBe(204);
	expect((await kit.fetch(new Request(`${ORIGIN}/mcp`, { headers: { authorization: 'Bearer good' } })))!.status).toBe(405);
});

test('a signed-in client initializes, lists every plugin\'s tools and calls one', async () => {
	const { post, rpc, tool } = await site('create update', { name: 'Example Site', instructions: 'Create drafts unless asked to publish.' });
	const first = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MCP_VERSIONS[1], capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
	expect(first.headers.get('mcp-session-id')).toMatch(/^t\./);
	expect((await first.json() as any).result).toMatchObject({ protocolVersion: MCP_VERSIONS[1], serverInfo: { name: 'example-com-otso', title: 'Example Site' }, instructions: 'Create drafts unless asked to publish.', capabilities: { tools: { listChanged: false } } });
	const listed = (await rpc('tools/list')).result.tools as { name: string; call?: unknown }[];
	expect(listed.map(one => one.name)).toEqual(['micropub_config', 'micropub_list_posts', 'micropub_get_post', 'micropub_create_post', 'micropub_update_post', 'whoami']);
	expect(listed.every(one => !('call' in one))).toBe(true);
	expect((await tool('whoami')).content[0].text).toBe('https://example.com/ via https://client.example.net/');
	// A tool's own failure is its answer; an unknown tool or method is a protocol error.
	expect(await tool('whoami', { fail: true })).toEqual({ content: [{ type: 'text', text: 'It broke' }], isError: true });
	expect((await rpc('tools/call', { name: 'nope' })).error.code).toBe(-32602);
	expect((await rpc('nope')).error.code).toBe(-32601);
	// A notification gets no answer; a batch gets one each.
	expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
	expect(await (await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'ping' }])).json()).toHaveLength(2);
});

test('the Micropub tools write and edit posts as the caller, within the token\'s scopes', async () => {
	const { dir, tool } = await site('create update draft');
	const created = await tool('micropub_create_post', { content: 'Written by a model', category: ['test'] });
	expect(created.isError).toBeUndefined();
	const location = /Location: (\S+)/.exec(created.content[0].text)![1];
	expect(location).toStartWith(`${ORIGIN}/`);
	const markdown = async (root: string) => (await readdir(root, { recursive: true })).filter(name => name.endsWith('.md'));
	const [file] = await markdown(dir);
	const saved = await readFile(join(dir, file), 'utf8');
	expect(saved).toContain('Written by a model');
	// A draft unless the model was asked to publish.
	expect(saved).toMatch(/draft/);
	// Content is Markdown, and stored as Markdown, so it is not shown as typed.
	expect(saved).toContain('_micropubContentFormat: markdown');

	const edited = await tool('micropub_update_post', { url: location, replace: { content: ['Edited by a model'] } });
	expect(edited.isError).toBeUndefined();
	expect(await readFile(join(dir, (await markdown(dir))[0]), 'utf8')).toContain('Edited by a model');
	expect(await readFile(join(dir, (await markdown(dir))[0]), 'utf8')).toContain('_micropubContentFormat: markdown');
	expect((await tool('micropub_get_post', { url: location })).content[0].text).toContain('Edited by a model');
	expect((await tool('micropub_config')).content[0].text).toContain('post-types');
	expect((await tool('micropub_update_post', { url: location })).content[0].text).toBe('Say what to change');

	// A token that may only read cannot create: Micropub itself refuses, and the model is told.
	const reader = await site('read');
	const refused = await reader.tool('micropub_create_post', { content: 'No' });
	expect(refused.isError).toBe(true);
	expect(refused.content[0].text).toContain('403');
	expect(await markdown(reader.dir)).toEqual([]);
});

test('a long list of posts is cut inside its text, and stays JSON with its cursor', () => {
	const items = Array.from({ length: 10 }, (_, index) => ({ type: ['h-entry'], properties: { url: [`${ORIGIN}/posts/${index}`], content: ['word '.repeat(2000)], name: ['A title'] } }));
	const text = fitList({ items, paging: { after: 'cursor-' + 'c'.repeat(300) } }, 30_000);
	expect(text.length).toBeLessThanOrEqual(30_000);
	const parsed = JSON.parse(text);
	expect(parsed.items).toHaveLength(10);
	expect(parsed.paging.after).toBe('cursor-' + 'c'.repeat(300));
	expect(parsed.items[9].properties.url).toEqual([`${ORIGIN}/posts/9`]);
	expect(parsed.items[0].properties.content[0]).toContain('cut short');
	// A list that fits is left alone.
	expect(JSON.parse(fitList({ items: items.slice(0, 1) }, 30_000)).items[0].properties.content[0]).toHaveLength(10_000);
});
