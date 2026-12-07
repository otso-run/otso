/**
 * An MCP server for your site: AI clients you approve (Claude, an editor, a script) call the
 * tools your other plugins offer, such as creating and editing posts. A client signs in the way
 * any app does, through the site's own authorization server, and each tool still checks what
 * the token may do.
 */
import { AUTH, MCP_TOOLS, PROTECTED_RESOURCES, ProtocolError, definePlugin } from '@otso/core';
import { MCP_CORS, mcpUnauthorized, serveMcp, type McpServerInfo } from './server';

export * from './server';

export interface McpSettings {
	path: string;
	name?: string;
	instructions?: string;
	authorizationServer?: string;
	scopes: string[];
}

const PATH = /^\/[A-Za-z0-9/_-]+$/;
const METADATA = '/.well-known/oauth-protected-resource';
const PUBLIC = { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' };

export const mcp = definePlugin<McpSettings>({
	manifest: {
		id: 'mcp', kind: 'endpoint', version: '0.1.0', name: 'MCP server',
		description: 'Lets AI clients you approve use your site\'s tools, such as writing and editing posts, over the Model Context Protocol.',
		capabilities: [],
		settings: {
			path: { type: 'string', title: 'Endpoint path', default: '/mcp' },
			name: { type: 'string', title: 'Server name', optional: true, description: 'Shown by clients. Your site\'s address when empty.' },
			instructions: { type: 'string', title: 'Instructions for clients', optional: true, description: 'A sentence or two a client gives its model, such as how you like drafts handled.' },
			authorizationServer: { type: 'url', title: 'Authorization server', optional: true, description: 'Where clients sign in. Your own site when empty, which is right with the IndieAuth server plugin.' },
			scopes: { type: 'string[]', title: 'Scopes clients may ask for', default: ['read', 'create', 'update', 'delete', 'draft', 'media'] }
		},
		provides: { routes: ['/mcp', `${METADATA}/*`], slots: ['protected-resources'], mcp: ['tools', 'streamable-http'] }
	},
	setup(kit) {
		const { path, instructions, scopes } = kit.settings;
		if (!PATH.test(path)) throw new Error('mcp path must be a path on your site, such as /mcp');
		const host = new URL(kit.origin).host;
		const name = kit.settings.name?.trim() || host;
		const issuer = kit.settings.authorizationServer ?? `${kit.origin}/`;
		const metadata = `${kit.origin}${METADATA}${path}`;

		// A client that names this endpoint when signing in, and asks for nothing, is offered these scopes.
		kit.provide(PROTECTED_RESOURCES, { resource: `${kit.origin}${path}`, scopes });
		// RFC 9728: how a client learns where to sign in for this server.
		const describe = () => Response.json({ resource: `${kit.origin}${path}`, authorization_servers: [issuer], scopes_supported: scopes, bearer_methods_supported: ['header'], resource_name: name }, { headers: PUBLIC });
		kit.route('GET', METADATA, describe);
		kit.route('GET', `${METADATA}${path}`, describe);

		kit.route(['GET', 'POST', 'OPTIONS', 'DELETE'], path, async request => {
			if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MCP_CORS });
			const authorization = request.headers.get('authorization') ?? '';
			if (!/^Bearer \S+$/i.test(authorization)) return mcpUnauthorized(metadata, host);
			const auth = kit.use(AUTH);
			if (!auth) return new Response('Not available here.', { status: 503, headers: MCP_CORS });
			let who: { me: string; clientId?: string };
			// Any live token for this site gets in; each tool checks the scope it needs.
			try { who = await auth.authorize(new Request(request.url, { headers: { authorization } }), ''); }
			catch (cause) {
				if (cause instanceof ProtocolError && cause.status < 500) return mcpUnauthorized(metadata, host, { error: 'invalid_token' });
				return new Response('Not available right now.', { status: 503, headers: MCP_CORS });
			}
			const caller = { authorization, me: who.me, ...(who.clientId ? { clientId: who.clientId } : {}) };
			const server: McpServerInfo = {
				name: `${host.replace(/[^a-z0-9]+/gi, '-')}-otso`, title: name, version: kit.manifest.version,
				...(instructions ? { instructions } : {}),
				tools: kit.all(MCP_TOOLS).flatMap(provider => provider(caller))
			};
			return serveMcp(request, server);
		});
	}
});
export default mcp;
