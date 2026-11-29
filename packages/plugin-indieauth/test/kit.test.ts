import * as runner from 'bun:test';
import { AUTH, ProtocolError, createKit, memoryBlobStore, memoryPlatform, type BlobStore } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { IndieAuthState, blobStateStorage, indieauth } from '../src/index';
import { createTestAuthenticator } from './helpers/webauthn';

const { test, expect } = runner;
manifestContract(runner, indieauth);

const ORIGIN = 'https://example.com';
const SETUP = 'a-long-setup-token-for-tests';
const base64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

async function site() {
	const platform = memoryPlatform();
	const kit = await createKit({ me: `${ORIGIN}/`, platform, plugins: [indieauth({ name: 'Owner', setupToken: SETUP, introspectionToken: 'another-servers-credential' })] });
	let cookie = '';
	const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
		const form = typeof body === 'string';
		const response = (await kit.fetch(new Request(ORIGIN + path, {
			method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
			headers: { ...(body === undefined ? {} : { origin: ORIGIN, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }), ...(cookie && !form ? { cookie } : {}), ...headers },
			...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) })
		})))!;
		const set = response.headers.get('set-cookie');
		if (set) cookie = set.split(';')[0];
		return response;
	};
	const json = async (path: string, body?: unknown, headers?: Record<string, string>) => (await call(path, body, headers)).json() as Promise<any>;
	return { kit, platform, call, json };
}

test('the whole path: first passkey, an app asks, the owner allows, the token works, and removing it ends it', async () => {
	const { kit, platform, call, json } = await site();
	const authenticator = await createTestAuthenticator('example.com', ORIGIN);

	// Discovery, and the account page with its script.
	const metadata = await json('/.well-known/oauth-authorization-server');
	expect(metadata).toMatchObject({ issuer: `${ORIGIN}/`, authorization_endpoint: `${ORIGIN}/auth`, token_endpoint: `${ORIGIN}/auth/token`, code_challenge_methods_supported: ['S256'] });
	const page = await call('/account');
	expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
	expect(await page.text()).toContain('<script src="/auth/account.js"></script>');
	expect((await call('/auth/account.js')).headers.get('content-type')).toContain('text/javascript');
	expect((await call('/auth/account.css')).headers.get('content-type')).toContain('text/css');
	expect(await json('/auth/session')).toMatchObject({ authenticated: false, credentialCount: 0, setupAvailable: true });

	// The setup token adds the first passkey and signs the owner in.
	expect((await call('/auth/passkey/register/options', { setupToken: 'wrong-setup-token-for-tests' })).status).toBe(401);
	const registration = await json('/auth/passkey/register/options', { setupToken: SETUP });
	const registered = await call('/auth/passkey/register/verify', { id: registration.id, response: await authenticator.registration(registration.options), setupToken: SETUP });
	expect(registered.status).toBe(200);
	expect(registered.headers.get('set-cookie')).toContain('HttpOnly; Secure; SameSite=Lax');
	const session = await json('/auth/session');
	expect(session).toMatchObject({ authenticated: true, credentialCount: 1, setupAvailable: false });
	// Setup is closed for good once a passkey exists.
	expect((await call('/auth/passkey/register/options', { setupToken: SETUP })).status).toBe(403);

	// An app sends the owner here with PKCE; the request waits on the account page.
	const verifier = 'v'.repeat(64);
	const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
	const client = { client_id: 'https://app.example.net/', redirect_uri: 'https://app.example.net/callback' };
	const asked = await call('/auth?' + new URLSearchParams({ response_type: 'code', ...client, state: 'xyz', scope: 'create update media', code_challenge: challenge, code_challenge_method: 'S256' }));
	expect(asked.status).toBe(303);
	const pending = new URL(asked.headers.get('location')!);
	expect(pending.pathname).toBe('/account');
	const id = pending.searchParams.get('request')!;
	expect(await json('/auth/request?id=' + encodeURIComponent(id))).toMatchObject({ clientId: client.client_id, scope: ['create', 'update', 'media'] });

	// The owner allows less than was asked. Without the CSRF token nothing is granted.
	expect((await call('/auth/consent', { id, scope: ['create'], csrf: 'guess' })).status).toBe(403);
	const allowed = await json('/auth/consent', { id, scope: ['create', 'update'], csrf: session.csrf });
	const back = new URL(allowed.redirect);
	expect(back.origin + back.pathname).toBe(client.redirect_uri);
	expect(back.searchParams.get('state')).toBe('xyz');
	expect(back.searchParams.get('iss')).toBe(`${ORIGIN}/`);

	// The app redeems the code once, with its verifier.
	const exchange = (code_verifier: string) => call('/auth/token', new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, ...client, code_verifier }).toString());
	expect((await exchange('w'.repeat(64))).status).toBe(400);
	const granted = await (await exchange(verifier)).json() as any;
	expect(granted).toMatchObject({ me: `${ORIGIN}/`, scope: 'create update', token_type: 'Bearer' });
	expect((await exchange(verifier)).status).toBe(400);
	expect(platform.stores.get('auth')!.keys()).toEqual(['indieauth/state.json']);
	expect(kit.use(AUTH)).toBeDefined();
});

test('tokens issued here are checked here, by scope, and stop working when removed', async () => {
	const { kit, call, json } = await site();
	const authenticator = await createTestAuthenticator('example.com', ORIGIN);
	const registration = await json('/auth/passkey/register/options', { setupToken: SETUP });
	await call('/auth/passkey/register/verify', { id: registration.id, response: await authenticator.registration(registration.options), setupToken: SETUP });
	const session = await json('/auth/session');

	const verifier = 'v'.repeat(64);
	const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
	const client = { client_id: 'https://app.example.net/', redirect_uri: 'https://app.example.net/callback' };
	const asked = await call('/auth?' + new URLSearchParams({ response_type: 'code', ...client, state: 's', scope: 'create update', code_challenge: challenge, code_challenge_method: 'S256' }));
	const id = new URL(asked.headers.get('location')!).searchParams.get('request')!;
	const code = new URL((await json('/auth/consent', { id, scope: ['create'], csrf: session.csrf })).redirect).searchParams.get('code')!;
	const granted = await json('/auth/token', new URLSearchParams({ grant_type: 'authorization_code', code, ...client, code_verifier: verifier }).toString());
	expect(granted).toMatchObject({ token_type: 'Bearer', me: `${ORIGIN}/`, scope: 'create' });
	expect(typeof granted.refresh_token).toBe('string');

	// Other plugins check the token through the auth slot, with no request to anywhere.
	const auth = kit.use(AUTH)!;
	const request = (token: string) => new Request(`${ORIGIN}/micropub`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
	expect(await auth.authorize(request(granted.access_token), 'create')).toMatchObject({ me: `${ORIGIN}/` });
	await expect(auth.authorize(request(granted.access_token), 'delete')).rejects.toBeInstanceOf(ProtocolError);
	await expect(auth.authorize(request('not-a-token'), 'create')).rejects.toBeInstanceOf(ProtocolError);

	// Another server may ask about a token only with the introspection credential.
	expect((await call('/auth/introspect', `token=${granted.access_token}`)).status).toBe(401);
	expect(await json('/auth/introspect', `token=${granted.access_token}`, { authorization: 'Bearer another-servers-credential' })).toMatchObject({ active: true, scope: 'create', client_id: client.client_id });

	// The owner sees the app in the list, without its secret, and removes it.
	const tokens = await json('/auth/tokens');
	expect(tokens).toHaveLength(1);
	expect(JSON.stringify(tokens)).not.toContain(granted.access_token);
	expect((await call('/auth/tokens/revoke', { id: tokens[0].id, csrf: session.csrf })).status).toBe(200);
	await expect(auth.authorize(request(granted.access_token), 'create')).rejects.toBeInstanceOf(ProtocolError);
	expect((await call('/auth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: granted.refresh_token, client_id: client.client_id }).toString())).status).toBe(400);

	// Signing in again with the passkey, then out.
	const login = await json('/auth/passkey/login/options', {});
	const verified = await call('/auth/passkey/login/verify', { id: login.id, response: await authenticator.authentication(login.options, { flags: 0x05 }) });
	expect(verified.status).toBe(200);
	const again = await json('/auth/session');
	expect((await call('/auth/logout', { csrf: again.csrf })).status).toBe(200);
	expect(await json('/auth/session')).toMatchObject({ authenticated: false, credentialCount: 1 });
});

test('nothing secret is stored or described in the clear', async () => {
	const { kit, platform, call, json } = await site();
	const authenticator = await createTestAuthenticator('example.com', ORIGIN);
	const registration = await json('/auth/passkey/register/options', { setupToken: SETUP });
	const registered = await call('/auth/passkey/register/verify', { id: registration.id, response: await authenticator.registration(registration.options), setupToken: SETUP });
	const session = await json('/auth/session');
	const personal = await json('/auth/tokens', { scope: ['read'], name: 'A script', csrf: session.csrf });
	const stored = await (await platform.stores.get('auth')!.get('indieauth/state.json'))!.text();
	expect(stored).not.toContain(personal.access_token);
	expect(stored).not.toContain(registered.headers.get('set-cookie')!.split(';')[0].split('=')[1]);
	expect(stored).not.toContain(SETUP);
	expect(JSON.stringify(kit.describe())).not.toContain(SETUP);
	expect(platform.stores.get('auth')!.keys()).toEqual(['indieauth/state.json']);
});

test('settings are checked when the site starts', async () => {
	const start = (settings: Record<string, unknown>) => createKit({ me: `${ORIGIN}/`, platform: memoryPlatform(), plugins: [indieauth({ name: 'Owner', ...settings })] });
	await expect(start({ setupToken: 'short' })).rejects.toThrow('at least 16');
	await expect(start({ accountPath: '/auth/account' })).rejects.toThrow('outside /auth');
	await expect(start({ tokenDays: 400 })).rejects.toThrow('between 1 and 90');
	const kit = await start({});
	expect((await (await kit.fetch(new Request(`${ORIGIN}/auth/session`)))!.json() as any).setupAvailable).toBe(false);
	expect((await kit.scheduled())[0]).toMatchObject({ plugin: 'indieauth', task: 'tidy', status: 'ran' });
});

test('two requests at once never lose a change, and reading costs no write', async () => {
	const blobs = memoryBlobStore();
	let puts = 0;
	const counted: BlobStore = { ...blobs, put: (key, value, options) => { puts++; return blobs.put(key, value, options); } };
	const settings = { issuer: `${ORIGIN}/`, me: `${ORIGIN}/`, rpID: 'example.com', rpName: 'Owner', tokenTTL: 3600 };
	// Two isolates, each with its own state object, share one store.
	const a = new IndieAuthState(blobStateStorage(counted), settings), b = new IndieAuthState(blobStateStorage(counted), settings);
	const request = (n: number) => ({ clientId: 'https://app.example.net/', redirectUri: `https://app.example.net/cb${n}`, scope: [], codeChallenge: 'a'.repeat(43) });
	const made = await Promise.all([a.invoke('createRequest', request(1)), b.invoke('createRequest', request(2)), a.invoke('createRequest', request(3)), b.invoke('createRequest', request(4))]);
	const state = await (await blobs.get('indieauth/state.json'))!.json<{ requests: Record<string, unknown> }>();
	expect(Object.keys(state.requests)).toHaveLength(4);
	expect(new Set(made.map(request => request.id)).size).toBe(4);
	const before = puts;
	expect(await a.invoke('introspectToken', { token: 'unknown' })).toEqual({ active: false });
	expect(await b.invoke('status', {})).toEqual({ credentialCount: 0, setupAvailable: false });
	expect(puts).toBe(before);
});
