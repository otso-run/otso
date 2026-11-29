import type { RequestHandler } from './$types';
import { ApiError, authorize } from '$lib/server/v1/http';
// Plain TypeScript with type-only imports, so they load here without the plugin packages installed.
import { ARCHIVE_INSTRUCTIONS, archiveTools } from '../../../../plugin-archive/src/tools';
import { MCP_CORS, serveMcp } from '../../../../plugin-mcp/src/server';

/**
 * An MCP server (https://modelcontextprotocol.io/) for this archive, over Streamable HTTP
 * with JSON answers and no session. It takes the same tokens as the Otso API: `otso mcp token`
 * makes one with the read scope, and capture adds the tool that saves a note. Each tool is
 * one request to /api/v1, made here with the caller's token, so scopes are checked there.
 */
const reply = (status: number, message: string) =>
  Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32001, message } },
    { status, headers: { ...MCP_CORS, ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {}) } }
  );

const mcp: RequestHandler = async ({ request, fetch }) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: MCP_CORS });
  let token;
  try {
    token = await authorize(request, 'read');
  } catch (err) {
    if (err instanceof ApiError) return reply(err.status, err.message);
    throw err;
  }
  const authorization = request.headers.get('authorization')!;
  // SvelteKit's fetch calls the /api/v1 routes in this process, without the network.
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`/api/v1${path}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), authorization } });
  return serveMcp(
    request,
    { name: 'otso', title: 'Otso', version: '0.1.0', instructions: ARCHIVE_INSTRUCTIONS, tools: archiveTools(call, { scopes: token.scopes }) },
    (client) => console.log(`[mcp] ${client.name || 'a client'} connected with token ${token.id} "${token.name}"`)
  );
};

export const POST = mcp;
export const GET = mcp;
export const DELETE = mcp;
export const OPTIONS = mcp;
