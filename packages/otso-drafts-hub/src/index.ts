/**
 * Otso drafts hub: live sync of the apps' drafts through Cloudflare.
 *
 *   // worker.ts
 *   export { DraftRoomObject, DraftIndexObject } from '@otso/drafts-hub';
 *   import { draftsHub } from '@otso/drafts-hub';
 *   export default draftsHub();
 *
 * Every request carries the Bearer token the app already uses for Micropub; the hub checks it
 * at the site's IndieAuth introspection endpoint, so there is no second sign-in.
 *
 *   GET    /v1/drafts                 every draft's id, title, type, modified time and heads
 *   GET    /v1/drafts/events          WebSocket: {"type":"changed","draft":{...}} when any draft changes
 *   GET    /v1/drafts/:id             the draft as Markdown, or its Automerge document with Accept: application/octet-stream
 *   POST   /v1/drafts/:id             Automerge changes or a whole document; answers with the merged document
 *   DELETE /v1/drafts/:id             marks the draft deleted on every device; its history stays. ?posted: it was
 *                                      posted, so it stays deleted whatever a device sends later
 *   GET    /v1/drafts/:id/sync        WebSocket of Automerge sync messages, for live editing
 *   GET    /v1/drafts/:id/history     every change: hash, device (actor), time
 *   GET    /v1/drafts/:id/history?at=<hash>   the draft as Markdown at that change
 *   POST   /v1/reports                a crash report from an app, {"app","version","report"}, written to the
 *                                      Worker's logs (turn on observability in wrangler.jsonc to keep them)
 */
import { authorize, ProtocolError } from '@otso/core';
import type { HubEnv } from './objects';

export { DraftRoomObject, DraftIndexObject, type HubEnv } from './objects';
export { DraftRoom, type DraftDoc, type DraftSummary, type RoomStorage } from './room';
export { toMarkdown, draftPath, slug, type DraftFields, type JSONValue } from './markdown';
export { commitSnapshot, type Committed } from './snapshot';
export { SUBPROTOCOL, BEARER_PROTOCOL, bearerProtocol } from './protocol';
import { SUBPROTOCOL, BEARER_PROTOCOL } from './protocol';

const DRAFT_ID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const CACHE_FOR = 60_000;

/** Introspection results for a minute, keyed by a hash of the token, so a busy socket doesn't ask each time. */
const cache = new Map<string, { value: unknown; until: number }>();

async function digest(token: string): Promise<string> {
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
	return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function introspector(env: HubEnv, fetcher: typeof fetch) {
	return async (token: string): Promise<unknown> => {
		const key = await digest(token);
		const hit = cache.get(key);
		if (hit && hit.until > Date.now()) return hit.value;
		const response = await fetcher(env.INTROSPECTION_ENDPOINT, {
			method: 'POST', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(8000),
			headers: { ...(env.INTROSPECTION_TOKEN?.trim() ? { Authorization: `Bearer ${env.INTROSPECTION_TOKEN}` } : {}), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ token }).toString()
		});
		if (response.status >= 500 || response.status === 429) throw new Error('Introspection unavailable');
		const value = response.ok ? await response.json().catch(() => ({ active: false })) : { active: false };
		// Only accepted tokens are kept, so a token that becomes valid isn't refused for a minute.
		if ((value as { active?: unknown }).active === true) {
			if (cache.size > 500) cache.clear();
			cache.set(key, { value, until: Date.now() + CACHE_FOR });
		}
		return value;
	};
}

export interface HubOptions { fetcher?: typeof fetch }

/**
 * Browsers (and Obsidian, which runs in one) can't set headers on a WebSocket, so a socket may
 * carry its token as the subprotocol `otso.bearer.<base64url token>`, offered beside `otso-drafts`.
 * Returns the request with an Authorization header in its place, or the request as it was.
 */
function tokenFromProtocol(request: Request): { request: Request; protocol: boolean } {
	if (request.headers.get('Authorization') || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return { request, protocol: false };
	const offered = (request.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map(item => item.trim());
	const carried = offered.find(item => item.startsWith(BEARER_PROTOCOL));
	if (!carried || !offered.includes(SUBPROTOCOL)) return { request, protocol: false };
	let token: string;
	try {
		const base64 = carried.slice(BEARER_PROTOCOL.length).replace(/-/g, '+').replace(/_/g, '/');
		token = new TextDecoder().decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0)));
	} catch { return { request, protocol: false }; }
	const headers = new Headers(request.headers);
	headers.set('Authorization', `Bearer ${token}`);
	headers.set('Sec-WebSocket-Protocol', SUBPROTOCOL);
	return { request: new Request(request.url, { method: request.method, headers }), protocol: true };
}

/** A browser drops a socket whose answer doesn't name one of the subprotocols it offered. */
function withProtocol(response: Response): Response {
	if (response.status !== 101) return response;
	const headers = new Headers(response.headers);
	headers.set('Sec-WebSocket-Protocol', SUBPROTOCOL);
	return new Response(null, { status: 101, headers, webSocket: (response as Response & { webSocket?: unknown }).webSocket } as ResponseInit);
}

export function draftsHub(options: HubOptions = {}) {
	const handle = async (request: Request, env: HubEnv): Promise<Response> => {
		const carried = tokenFromProtocol(request);
		const response = await route(carried.request, env, options);
		return carried.protocol ? withProtocol(response) : response;
	};
	return { fetch: handle };
}

async function route(request: Request, env: HubEnv, options: HubOptions): Promise<Response> {
	const url = new URL(request.url);
	const parts = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
	if (parts[0] !== 'v1' || !['drafts', 'reports'].includes(parts[1] ?? '')) return new Response('Not found', { status: 404 });
	try {
		await authorize(request, env.SCOPE || 'create', {
			me: env.ME, introspectionEndpoint: env.INTROSPECTION_ENDPOINT,
			introspect: introspector(env, options.fetcher ?? fetch)
		});
	} catch (error) {
		if (error instanceof ProtocolError) {
			return new Response(JSON.stringify({ error: error.code, error_description: error.message }), {
				status: error.status, headers: { 'Content-Type': 'application/json', ...(error.status === 401 ? { 'WWW-Authenticate': 'Bearer error="invalid_token"' } : {}) }
			});
		}
		throw error;
	}

	if (parts[1] === 'reports') {
		if (parts.length !== 2) return new Response('Not found', { status: 404 });
		if (request.method !== 'POST') return new Response(null, { status: 405 });
		return report(request);
	}

	const index = () => env.DRAFT_INDEX.get(env.DRAFT_INDEX.idFromName('index'));
	if (parts.length === 2) {
		if (request.method !== 'GET') return new Response(null, { status: 405 });
		return index().fetch(new Request(`https://index/list${url.search}`, { method: 'GET' }));
	}
	if (parts.length === 3 && parts[2] === 'events') return index().fetch(request);

	const id = parts[2]!.toUpperCase();
	if (!DRAFT_ID.test(id) || parts.length > 4 || (parts[3] && !['sync', 'history'].includes(parts[3]))) {
		return new Response('Not found', { status: 404 });
	}
	if (parts[3] === 'sync' && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
		return new Response('Expected a WebSocket', { status: 426, headers: { Upgrade: 'websocket' } });
	}
	const headers = new Headers(request.headers);
	headers.set('X-Draft-Id', id);
	headers.delete('Authorization');
	const room = env.DRAFT_ROOMS.get(env.DRAFT_ROOMS.idFromName(id));
	const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
	return room.fetch(new Request(request.url, { method: request.method, headers, body }));
}

const REPORT_LIMIT = 32_000;

/** Writes an app's crash report to the Worker's logs, where the owner can read it in the Cloudflare dashboard. */
async function report(request: Request): Promise<Response> {
	const text = await request.text();
	if (text.length > REPORT_LIMIT) return new Response('Too large', { status: 413 });
	let body: { app?: unknown; version?: unknown; report?: unknown };
	try { body = JSON.parse(text); } catch { return new Response('Expected JSON', { status: 400 }); }
	const field = (value: unknown, limit: number) => (typeof value === 'string' ? value.slice(0, limit) : '');
	const entry = { otsoReport: true, app: field(body.app, 100), version: field(body.version, 100), report: field(body.report, REPORT_LIMIT) };
	if (!entry.report) return new Response('Expected a report', { status: 400 });
	console.error(JSON.stringify(entry));
	return new Response(null, { status: 204 });
}
