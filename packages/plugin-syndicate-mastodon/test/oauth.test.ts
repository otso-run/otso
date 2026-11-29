import { expect, test } from 'bun:test';
import { CONNECTIONS, MASTODON_ACCESS, createKit, memoryBlobStore, memoryPlatform, sha256, type BlobStore } from '@otso/core';
import { MASTODON_SCOPE, connectionStatus, disconnect, finishConnect, mastodonCredentials, mastodonOAuthConfig, mastodonSyndicator, sendToMastodon, startConnect } from '../src/index';
import { instanceOrigin } from '../src/oauth';

const INSTANCE = 'https://social.example.org';
const SITE = 'https://example.com';
const CALLBACK = `${SITE}/auth/connections/mastodon/callback`;

const bucket = () => memoryBlobStore();
const keys = async (store: BlobStore) => (await store.list()).objects.map(object => object.key);

/** One Mastodon instance: app registration, the token endpoint, and the API. */
function network(options: { scope?: string; oauthStatus?: number; tokenError?: string; staticAccount?: string | number } = {}) {
	const calls: { url: string; init?: RequestInit; form?: URLSearchParams; json?: Record<string, unknown> }[] = [];
	const revoked: string[] = [];
	let apps = 0, tokens = 0;
	const fetcher = async (url: string, init: RequestInit = {}) => {
		const form = init.body instanceof URLSearchParams ? init.body : undefined;
		const json = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
		calls.push({ url, init, form, json });
		const bearer = new Headers(init.headers).get('authorization')?.replace(/^Bearer /, '');
		if (url === `${INSTANCE}/api/v1/apps`) { apps++; return Response.json({ client_id: `client-${apps}`, client_secret: `secret-${apps}` }); }
		if (url === `${INSTANCE}/oauth/token`) {
			if (options.tokenError) return Response.json({ error: options.tokenError }, { status: 401 });
			return Response.json({ access_token: `oauth-${++tokens}`, token_type: 'Bearer', scope: options.scope ?? MASTODON_SCOPE, created_at: 1 });
		}
		if (url === `${INSTANCE}/oauth/revoke`) { revoked.push(form!.get('token')!); return Response.json({}); }
		// The token from settings can be for another account, or not allowed to read its own.
		if (url === `${INSTANCE}/api/v1/accounts/verify_credentials` && bearer === 'static' && typeof options.staticAccount === 'number') return Response.json({ error: 'This action is outside the authorized scopes' }, { status: options.staticAccount });
		if (url === `${INSTANCE}/api/v1/accounts/verify_credentials` && bearer === 'static' && options.staticAccount) return Response.json({ id: options.staticAccount, username: 'someone' });
		if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) return Response.json({ id: '42', username: 'owner', url: `${INSTANCE}/@owner` });
		if (url === `${INSTANCE}/api/v1/statuses`) {
			if (bearer?.startsWith('oauth-') && options.oauthStatus) return Response.json({ error: 'The access token was revoked' }, { status: options.oauthStatus });
			return Response.json({ id: '900', url: `${INSTANCE}/@owner/900` });
		}
		throw new Error('Unexpected fetch ' + url);
	};
	return { fetcher, calls, revoked, apps: () => apps };
}

const config = (store: ReturnType<typeof bucket>) => mastodonOAuthConfig('https://example.com/', store, INSTANCE)!;

async function connected(options: Parameters<typeof network>[0] = {}) {
	const store = bucket(), oauth = config(store), net = network(options);
	const page = new URL(await startConnect(oauth, 'browser-1', net.fetcher));
	await finishConnect(oauth, new URLSearchParams({ state: page.searchParams.get('state')!, code: 'code-1' }), 'browser-1', net.fetcher);
	return { store, oauth, net, page };
}

const post = { url: 'https://example.com/2026/11/26/hello/', text: 'Hello', published: '2026-11-26T12:00:00Z', idempotencyKey: 'key-1' };

test('an instance must be a public HTTPS hostname, with nothing after it', () => {
	expect(instanceOrigin('mastodon.example')).toBe('https://mastodon.example');
	expect(instanceOrigin(' https://Mastodon.Example/ ')).toBe('https://mastodon.example');
	for (const value of ['', 'localhost', 'http://mastodon.example', 'https://127.0.0.1', 'https://2130706433', 'https://[::1]', 'https://10.0.0.5', 'https://169.254.169.254', 'https://mastodon.example:8443', 'https://user:pass@mastodon.example', 'https://box.internal', 'https://printer.local', 'https://mastodon.example/admin', 'https://mastodon.example/?next=1', 'x'.repeat(301)])
		expect(instanceOrigin(value)).toBeUndefined();
	const store = bucket();
	expect(mastodonOAuthConfig('https://example.com/', store, 'https://192.168.1.10')).toBeUndefined();
	expect(mastodonOAuthConfig('http://localhost:5173/', store, INSTANCE)).toBeUndefined();
	expect(mastodonOAuthConfig('https://example.com/', undefined, INSTANCE)).toBeUndefined();
});

test('connecting registers the app once, sends a PKCE request, and stores who approved', async () => {
	const { store, oauth, net, page } = await connected();
	expect(page.origin + page.pathname).toBe(`${INSTANCE}/oauth/authorize`);
	expect(Object.fromEntries(page.searchParams)).toMatchObject({ response_type: 'code', client_id: 'client-1', redirect_uri: CALLBACK, scope: MASTODON_SCOPE, code_challenge_method: 'S256' });
	const app = net.calls.find(call => call.url.endsWith('/api/v1/apps'))!.json!;
	expect(app).toMatchObject({ client_name: 'example.com', redirect_uris: CALLBACK, scopes: MASTODON_SCOPE, website: 'https://example.com' });
	const token = net.calls.find(call => call.url.endsWith('/oauth/token'))!.form!;
	expect(token.get('client_secret')).toBe('secret-1');
	expect(await sha256(token.get('code_verifier')!)).toBe(page.searchParams.get('code_challenge')!);
	const status = await connectionStatus(oauth, true);
	expect(status).toMatchObject({ connected: true, instance: 'social.example.org', account: 'owner@social.example.org', accountUrl: `${INSTANCE}/@owner`, tokenFallback: true });
	// Nothing secret reaches the account page.
	expect(JSON.stringify(status)).not.toMatch(/oauth-1|secret-1/);
	expect((await keys(store)).some(key => key.includes('/pending/'))).toBe(false);
	// A second connect reuses the registered app, and the earlier token is revoked.
	const again = new URL(await startConnect(oauth, 'browser-1', net.fetcher));
	await finishConnect(oauth, new URLSearchParams({ state: again.searchParams.get('state')!, code: 'code-2' }), 'browser-1', net.fetcher);
	expect(net.apps()).toBe(1);
	expect(net.revoked).toEqual(['oauth-1']);
});

test('a sign-in only finishes once, in the browser that started it, within ten minutes', async () => {
	const store = bucket(), oauth = config(store), net = network();
	const start = async () => new URL(await startConnect(oauth, 'browser-1', net.fetcher, 1_000)).searchParams.get('state')!;
	await expect(finishConnect(oauth, new URLSearchParams({ state: await start(), code: 'c' }), 'browser-2', net.fetcher, 2_000)).rejects.toThrow('browser');
	await expect(finishConnect(oauth, new URLSearchParams({ state: await start(), code: 'c' }), undefined, net.fetcher, 2_000)).rejects.toThrow('browser');
	await expect(finishConnect(oauth, new URLSearchParams({ state: await start(), error: 'access_denied' }), 'browser-1', net.fetcher, 2_000)).rejects.toThrow('not allowed');
	await expect(finishConnect(oauth, new URLSearchParams({ state: 'made-up', code: 'c' }), 'browser-1', net.fetcher, 2_000)).rejects.toThrow('expired');
	const state = await start();
	await expect(finishConnect(oauth, new URLSearchParams({ state, code: 'c' }), 'browser-1', net.fetcher, 20 * 60_000)).rejects.toThrow('expired');
	// Used once, even when it failed.
	await expect(finishConnect(oauth, new URLSearchParams({ state, code: 'c' }), 'browser-1', net.fetcher, 2_000)).rejects.toThrow('expired');
	expect((await connectionStatus(oauth, false)).connected).toBe(false);
	expect(net.calls.some(call => call.url.endsWith('/oauth/token'))).toBe(false);
});

test('a grant that cannot post is revoked, and a forgotten app is registered afresh', async () => {
	const store = bucket(), oauth = config(store), readOnly = network({ scope: 'read:accounts' });
	const page = new URL(await startConnect(oauth, 'b', readOnly.fetcher));
	await expect(finishConnect(oauth, new URLSearchParams({ state: page.searchParams.get('state')!, code: 'c' }), 'b', readOnly.fetcher)).rejects.toThrow('did not allow posting');
	expect(readOnly.revoked).toEqual(['oauth-1']);
	expect((await connectionStatus(oauth, false)).connected).toBe(false);

	const forgotten = network({ tokenError: 'invalid_client' });
	const next = new URL(await startConnect(oauth, 'b', forgotten.fetcher));
	expect(forgotten.apps()).toBe(0);
	await expect(finishConnect(oauth, new URLSearchParams({ state: next.searchParams.get('state')!, code: 'c' }), 'b', forgotten.fetcher)).rejects.toThrow('invalid_client');
	await startConnect(oauth, 'b', forgotten.fetcher);
	expect(forgotten.apps()).toBe(1);
});

test('posts go out with the OAuth token once connected, and the account page shows it', async () => {
	const { oauth, net } = await connected();
	const url = await sendToMastodon({ instance: INSTANCE, token: 'static', oauth }, post, net.fetcher);
	expect(url).toBe(`${INSTANCE}/@owner/900`);
	expect(new Headers(net.calls.at(-1)!.init!.headers).get('authorization')).toBe('Bearer oauth-1');
	expect((await connectionStatus(oauth, true)).lastPostAt).toBeGreaterThan(0);
});

test('a revoked OAuth token falls back to the static token and asks for a reconnect', async () => {
	const { oauth, net } = await connected({ oauthStatus: 401 });
	const account = { instance: INSTANCE, token: 'static', oauth };
	expect(await sendToMastodon(account, post, net.fetcher)).toBe(`${INSTANCE}/@owner/900`);
	const sends = net.calls.filter(call => call.url.endsWith('/api/v1/statuses'));
	expect(sends.map(call => new Headers(call.init!.headers).get('authorization'))).toEqual(['Bearer oauth-1', 'Bearer static']);
	// The same idempotency key both times, so the instance cannot post it twice.
	expect(new Set(sends.map(call => new Headers(call.init!.headers).get('idempotency-key'))).size).toBe(1);
	const status = await connectionStatus(oauth, true);
	expect(status.connected).toBe(false);
	expect(status.broken?.reason).toContain('401');
	expect(status.fallback?.reason).toContain('401');
	// From then on the static token is used straight away.
	expect(await mastodonCredentials(account)).toMatchObject({ token: 'static', auth: 'token' });
});

test('a static token for another account never takes over from the connection', async () => {
	const { oauth, net } = await connected({ oauthStatus: 401, staticAccount: '77' });
	const account = { instance: INSTANCE, token: 'static', oauth };
	await expect(sendToMastodon(account, post, net.fetcher)).rejects.toThrow('another account than the one connected (owner@social.example.org)');
	expect(net.calls.filter(call => call.url.endsWith('/api/v1/statuses')).map(call => new Headers(call.init!.headers).get('authorization'))).toEqual(['Bearer oauth-1']);
	// And not on the next send either, when the connection is already marked for reconnecting.
	await expect(sendToMastodon(account, post, net.fetcher)).rejects.toThrow('another account');

	// A token that may not read its own account can't be checked, and works as before.
	const unreadable = await connected({ oauthStatus: 401, staticAccount: 403 });
	expect(await sendToMastodon({ instance: INSTANCE, token: 'static', oauth: unreadable.oauth }, post, unreadable.net.fetcher)).toBe(`${INSTANCE}/@owner/900`);
});

test('without a static token, a refused connection stops the send with a reason', async () => {
	const { oauth, net } = await connected({ oauthStatus: 403 });
	await expect(sendToMastodon({ instance: INSTANCE, oauth }, post, net.fetcher)).rejects.toThrow('Mastodon needs reconnecting');
	// A 403 can be about one post, so the connection itself is kept.
	expect((await connectionStatus(oauth, false)).connected).toBe(true);
	await expect(mastodonCredentials({ instance: INSTANCE })).rejects.toThrow('not connected');
});

test('disconnecting revokes the token and forgets the session', async () => {
	const { store, oauth, net } = await connected();
	await disconnect(oauth, net.fetcher);
	expect(net.revoked).toEqual(['oauth-1']);
	expect(await connectionStatus(oauth, true)).toMatchObject({ connected: false, tokenFallback: true });
	expect((await keys(store)).filter(key => key.endsWith('session.json'))).toEqual([]);
	expect(await mastodonCredentials({ instance: INSTANCE, token: 'static', oauth })).toMatchObject({ token: 'static', auth: 'token' });
});

test('a session for another instance is ignored', async () => {
	const { store } = await connected();
	const moved = mastodonOAuthConfig('https://example.com/', store, 'https://other.example.org')!;
	expect((await connectionStatus(moved, false)).connected).toBe(false);
	await expect(mastodonCredentials({ instance: moved.instance, oauth: moved })).rejects.toThrow('not connected');
});


test('the plugin offers the connection to the account page, and its token to an importer', async () => {
	const net = network();
	const platform = memoryPlatform();
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		// The public-only fetcher looks the host up first.
		if (url.startsWith('https://cloudflare-dns.com/')) return Response.json({ Status: 0, Answer: [{ type: new URL(url).searchParams.get('type') === 'AAAA' ? 28 : 1, data: new URL(url).searchParams.get('type') === 'AAAA' ? '2606:4700::1' : '93.184.216.34' }] });
		return net.fetcher(url, init);
	}) as typeof globalThis.fetch;
	const kit = await createKit({ me: `${SITE}/`, platform, fetch, plugins: [mastodonSyndicator({ instance: INSTANCE })] });
	const [connection] = kit.all(CONNECTIONS);
	expect(connection).toMatchObject({ id: 'mastodon', name: 'Mastodon' });
	expect(await connection.status()).toEqual({ connected: false });
	expect(await kit.use(MASTODON_ACCESS)!.token()).toBeUndefined();
	const page = new URL(await connection.connect('browser-1'));
	expect(page.searchParams.get('redirect_uri')).toBe(CALLBACK);
	await connection.finish(new URLSearchParams({ state: page.searchParams.get('state')!, code: 'c' }), 'browser-1');
	expect(await connection.status()).toMatchObject({ connected: true, account: 'owner@social.example.org' });
	expect(await kit.use(MASTODON_ACCESS)!.token()).toBe('oauth-1');
	await connection.disconnect();
	expect(await connection.status()).toEqual({ connected: false });

	// With signing in turned off there is no connection, and a token is required.
	const plain = await createKit({ me: `${SITE}/`, platform: memoryPlatform(), plugins: [mastodonSyndicator({ instance: INSTANCE, token: 'static', signIn: false })] });
	expect(plain.all(CONNECTIONS)).toEqual([]);
	expect(await plain.use(MASTODON_ACCESS)!.token()).toBe('static');
	await expect(createKit({ me: `${SITE}/`, platform: memoryPlatform(), plugins: [mastodonSyndicator({ instance: INSTANCE, signIn: false })] })).rejects.toThrow('access token');
});
