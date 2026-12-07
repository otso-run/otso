import { expect, test } from 'bun:test';
import { CONNECTIONS, DeliveryError, PROTECTED_RESOURCES, createKit, definePlugin, memoryPlatform, type ConnectionStatus } from '@otso/core';
import { indieauth } from '../src/index';
import { createTestAuthenticator } from './helpers/webauthn';

const ORIGIN = 'https://example.com';
const SETUP = 'a-long-setup-token-for-tests';

/** A stand-in for a plugin that connects an account by signing in elsewhere. */
function fakeService() {
	const log: string[] = [];
	let status: ConnectionStatus = { connected: false };
	let binding = '';
	const plugin = definePlugin({
		manifest: { id: 'fake-service', kind: 'syndicator', version: '0.1.0', capabilities: [] },
		setup(kit) {
			kit.provide(CONNECTIONS, {
				id: 'fake', name: 'Fake Service',
				status: async () => status,
				async connect(value) { binding = value; log.push('connect'); return 'https://service.example.org/authorize?state=s1'; },
				async finish(query, value) {
					log.push('finish');
					if (value !== binding) throw new DeliveryError('Finish connecting in the browser that started it.', false);
					if (query.get('code') === 'boom') throw new Error('secret internal detail');
					status = { connected: true, account: 'owner@service.example.org', connectedAt: 1 };
				},
				async disconnect() { log.push('disconnect'); status = { connected: false }; }
			});
		}
	});
	return { plugin, log };
}

async function site() {
	const service = fakeService();
	// Listed after the auth plugin, as a syndicator usually is.
	const kit = await createKit({ me: `${ORIGIN}/`, platform: memoryPlatform(), plugins: [indieauth({ name: 'Owner', setupToken: SETUP }), service.plugin()] });
	const cookies = new Map<string, string>();
	const call = async (path: string, body?: unknown, options: { cookies?: boolean; origin?: string } = {}) => {
		const response = (await kit.fetch(new Request(ORIGIN + path, {
			method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
			headers: { ...(body === undefined ? {} : { origin: options.origin ?? ORIGIN, 'content-type': 'application/json' }), ...(options.cookies === false || !cookies.size ? {} : { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') }) },
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		})))!;
		for (const set of response.headers.getSetCookie()) {
			const [name, value] = set.split(';')[0].split('=');
			if (value) cookies.set(name, value); else cookies.delete(name);
		}
		return response;
	};
	const authenticator = await createTestAuthenticator('example.com', ORIGIN);
	const registration = await (await call('/auth/passkey/register/options', { setupToken: SETUP })).json() as any;
	await call('/auth/passkey/register/verify', { id: registration.id, response: await authenticator.registration(registration.options), setupToken: SETUP });
	const { csrf } = await (await call('/auth/session')).json() as { csrf: string };
	return { ...service, call, csrf, cookies };
}

test('the owner sees connections, connects one in the same browser, and disconnects it', async () => {
	const { call, csrf, cookies, log } = await site();
	expect(await (await call('/auth/connections')).json()).toEqual({ connections: [{ id: 'fake', name: 'Fake Service', connected: false }] });

	const started = await call('/auth/connections', { id: 'fake', action: 'connect', csrf });
	expect(await started.json()).toEqual({ redirect: 'https://service.example.org/authorize?state=s1' });
	expect(started.headers.get('set-cookie')).toMatch(/^__Host-otso-connect-fake=[\w-]{20,}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);

	const back = await call('/auth/connections/fake/callback?state=s1&code=c1');
	expect(back.status).toBe(303);
	expect(back.headers.get('location')).toBe(`${ORIGIN}/account?connection=fake&result=connected`);
	// The binding cookie is used up.
	expect(cookies.has('__Host-otso-connect-fake')).toBe(false);
	expect(await (await call('/auth/connections')).json()).toEqual({ connections: [{ id: 'fake', name: 'Fake Service', connected: true, account: 'owner@service.example.org', connectedAt: 1 }] });

	const gone = await call('/auth/connections', { id: 'fake', action: 'disconnect', csrf });
	expect(await gone.json()).toEqual({ connections: [{ id: 'fake', name: 'Fake Service', connected: false }] });
	expect(log).toEqual(['connect', 'finish', 'disconnect']);
});

test('nobody but the signed-in owner, on this site, with the CSRF token, can start or finish', async () => {
	const { call, csrf, log } = await site();
	expect((await call('/auth/connections', undefined, { cookies: false })).status).toBe(401);
	expect((await call('/auth/connections', { id: 'fake', action: 'connect', csrf }, { cookies: false })).status).toBe(401);
	expect((await call('/auth/connections', { id: 'fake', action: 'connect', csrf: 'guess' })).status).toBe(403);
	expect((await call('/auth/connections', { id: 'fake', action: 'connect', csrf }, { origin: 'https://elsewhere.example.net' })).status).toBe(403);
	expect((await call('/auth/connections', { id: 'unknown', action: 'connect', csrf })).status).toBe(404);
	expect((await call('/auth/connections', { id: 'fake', action: 'sideways', csrf })).status).toBe(400);
	expect((await call('/auth/connections/unknown/callback?code=c')).status).toBe(404);
	expect(log).toEqual([]);

	// Signed out, the callback does not reach the plugin.
	const signedOut = await call('/auth/connections/fake/callback?state=s1&code=c1', undefined, { cookies: false });
	expect(new URL(signedOut.headers.get('location')!).searchParams.get('message')).toBe('Sign in, then connect Fake Service again.');
	expect(log).toEqual([]);

	// A known refusal is shown; anything else is kept to a plain sentence.
	const other = await call('/auth/connections/fake/callback?state=s1&code=c1');
	expect(new URL(other.headers.get('location')!).searchParams.get('message')).toBe('Finish connecting in the browser that started it.');
	await call('/auth/connections', { id: 'fake', action: 'connect', csrf });
	const broke = await call('/auth/connections/fake/callback?state=s1&code=boom');
	expect(Object.fromEntries(new URL(broke.headers.get('location')!).searchParams)).toEqual({ connection: 'fake', result: 'error', message: 'Fake Service could not be connected.' });
});

test('a client that names a resource another plugin protects, and asks for nothing, is offered that resource\'s scopes', async () => {
	const resource = definePlugin({
		manifest: { id: 'fake-resource', kind: 'endpoint', version: '0.1.0', capabilities: [] },
		// `made-up` is not a scope this server knows, so it is never offered.
		setup(kit) { kit.provide(PROTECTED_RESOURCES, { resource: `${ORIGIN}/mcp`, scopes: ['read', 'create', 'made-up'] }); }
	});
	const fetch = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		if (url.hostname === 'cloudflare-dns.com') return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] });
		if (url.href === 'https://client.example.net/') return new Response('<link rel="redirect_uri" href="https://client.example.net/callback">', { headers: { 'content-type': 'text/html' } });
		return new Response('', { status: 404 });
	}) as typeof globalThis.fetch;
	const kit = await createKit({ me: `${ORIGIN}/`, platform: memoryPlatform(), fetch, plugins: [indieauth({ name: 'Owner', setupToken: SETUP }), resource()] });
	const ask = async (extra: Record<string, string>) => {
		const response = (await kit.fetch(new Request(`${ORIGIN}/auth?` + new URLSearchParams({ response_type: 'code', client_id: 'https://client.example.net/', redirect_uri: 'https://client.example.net/callback', state: 's', code_challenge: 'A'.repeat(43), code_challenge_method: 'S256', ...extra }), { redirect: 'manual' })))!;
		expect(response.status).toBe(303);
		return new URL(response.headers.get('location')!).searchParams.get('request')!;
	};
	// Read the waiting request as the signed-in owner would.
	const authenticator = await createTestAuthenticator('example.com', ORIGIN);
	const json = (path: string, body?: unknown, cookie = '') => kit.fetch(new Request(ORIGIN + path, { method: body ? 'POST' : 'GET', headers: { ...(body ? { origin: ORIGIN, 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })) as Promise<Response>;
	const registration = await (await json('/auth/passkey/register/options', { setupToken: SETUP })).json() as any;
	const signedIn = await json('/auth/passkey/register/verify', { id: registration.id, response: await authenticator.registration(registration.options), setupToken: SETUP });
	const cookie = signedIn.headers.get('set-cookie')!.split(';')[0];
	const scopeOf = async (id: string) => ((await (await json('/auth/request?id=' + encodeURIComponent(id), undefined, cookie)).json()) as { scope: string[] }).scope;

	expect(await scopeOf(await ask({ resource: `${ORIGIN}/mcp` }))).toEqual(['read', 'create']);
	// Asking for something specific is honoured as asked, and an unknown resource offers nothing.
	expect(await scopeOf(await ask({ resource: `${ORIGIN}/mcp`, scope: 'update' }))).toEqual(['update']);
	expect(await scopeOf(await ask({ resource: `${ORIGIN}/other` }))).toEqual([]);
});
