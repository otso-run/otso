/**
 * Connected accounts on the owner's account page. Other plugins offer a connection (signing
 * in to Mastodon, say) through the `connections` slot; these routes list them and run the
 * sign-in, so only the signed-in owner can start one, from this site, in one browser.
 *
 *   GET  /auth/connections                  what is connected (owner's session)
 *   POST /auth/connections                  { id, action: 'connect' | 'disconnect', csrf }
 *   GET  /auth/connections/<id>/callback    where the other service sends the owner back
 */
import { DeliveryError, randomToken, type Connection } from '@otso/core';
import type { AuthRPC } from './contracts';

const SESSION_COOKIE = '__Host-indieauth-session';
const PRIVATE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' };
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const bindingName = (id: string) => `__Host-otso-connect-${id}`;
const bindingCookie = (id: string, value: string, maxAge = 600) => `${bindingName(id)}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const cookie = (request: Request, name: string) => request.headers.get('cookie')?.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);

async function same(a: string, b: string): Promise<boolean> {
	const [x, y] = await Promise.all([a, b].map(async value => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))));
	let difference = 0;
	for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i];
	return difference === 0;
}

export interface ConnectionsConfig {
	origin: string;
	accountPath: string;
	store: AuthRPC;
	/** Read at request time, so plugins listed after this one are included. */
	connections(): Connection[];
	clientIpHeader?: string;
	onError?(error: unknown): void;
}

export function createConnectionsHandler(config: ConnectionsConfig) {
	const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers: { ...PRIVATE, ...headers } });
	const session = async (request: Request) => {
		const token = cookie(request, SESSION_COOKIE);
		return token ? config.store.invoke('session', { token }) : null;
	};
	const limited = async (request: Request, what: string) =>
		!(await config.store.invoke('rateLimit', { key: `${(config.clientIpHeader ? request.headers.get(config.clientIpHeader) : null) ?? 'unknown'}:connections:${what}` }));
	const shown = (cause: unknown, fallback: string) => {
		if (cause instanceof DeliveryError) return cause.message.slice(0, 200);
		config.onError?.(cause);
		return fallback;
	};

	return async (request: Request, route: { url: URL; rest: string }): Promise<Response> => {
		const { url } = route;
		if (url.origin !== config.origin) return json({ error: 'invalid_request' }, 400);
		const all = config.connections();
		const callback = /^\/auth\/connections\/([^/]+)\/callback$/.exec(url.pathname);
		if (callback) {
			if (request.method !== 'GET') return json({ error: 'invalid_request' }, 405);
			const connection = all.find(candidate => candidate.id === callback[1]);
			if (!connection || !ID.test(connection.id)) return json({ error: 'not_found' }, 404);
			const back = (result: 'connected' | 'error', message?: string) => {
				const target = new URL(config.accountPath, config.origin);
				target.searchParams.set('connection', connection.id);
				target.searchParams.set('result', result);
				if (message) target.searchParams.set('message', message);
				return new Response(null, { status: 303, headers: { ...PRIVATE, location: target.href, 'set-cookie': bindingCookie(connection.id, '', 0), 'referrer-policy': 'no-referrer' } });
			};
			if (await limited(request, 'callback')) return back('error', 'Too many attempts. Please wait before trying again.');
			if (!(await session(request))) return back('error', `Sign in, then connect ${connection.name} again.`);
			try {
				await connection.finish(url.searchParams, cookie(request, bindingName(connection.id)));
				return back('connected');
			} catch (cause) { return back('error', shown(cause, `${connection.name} could not be connected.`)); }
		}
		if (url.pathname !== '/auth/connections') return json({ error: 'not_found' }, 404);
		const owner = await session(request);
		if (!owner) return json({ error: 'invalid_owner_auth' }, 401);
		const list = async () => ({ connections: await Promise.all(all.filter(connection => ID.test(connection.id)).map(async connection => ({ id: connection.id, name: connection.name, ...(await connection.status()) }))) });
		if (request.method === 'GET') return json(await list());
		if (request.method !== 'POST') return json({ error: 'invalid_request' }, 405);
		if (request.headers.get('origin') !== config.origin) return json({ error: 'access_denied' }, 403);
		if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' || Number(request.headers.get('content-length')) > 4096) return json({ error: 'invalid_request' }, 400);
		const body = await request.json().catch(() => ({})) as { id?: unknown; action?: unknown; csrf?: unknown };
		if (typeof body.csrf !== 'string' || !(await same(body.csrf, owner.csrf))) return json({ error: 'csrf_failed' }, 403);
		const connection = all.find(candidate => candidate.id === body.id);
		if (!connection || !ID.test(connection.id)) return json({ error: 'not_found' }, 404);
		// Connecting makes this server call the other service, so it is rationed.
		if (await limited(request, 'start')) return json({ error: 'slow_down' }, 429);
		try {
			if (body.action === 'disconnect') { await connection.disconnect(); return json(await list()); }
			if (body.action !== 'connect') return json({ error: 'invalid_request' }, 400);
			const binding = randomToken();
			return json({ redirect: await connection.connect(binding) }, 200, { 'set-cookie': bindingCookie(connection.id, binding) });
		} catch (cause) { return json({ error: 'connection_failed', message: shown(cause, `${connection.name} could not be reached.`) }, 502); }
	};
}
