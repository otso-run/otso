import { expect, test } from 'bun:test';
import { CONNECTIONS, createKit, memoryBlobStore, memoryPlatform, sha256, type BlobStore } from '@otso/core';
import { oauthAgent } from '../src/oauth';
import { BLUESKY_SCOPE, blueskyOAuthConfig, blueskySyndicator, clientMetadata, connectionStatus, disconnect, finishConnect, sendToBluesky, startConnect } from '../src/index';

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const PDS = 'https://pds.example.org';
const AS = 'https://auth.example.org';
const SITE = 'https://example.com';
const HANDLE = 'owner.example.com';
const CALLBACK = `${SITE}/auth/connections/bluesky/callback`;

const bucket = () => memoryBlobStore();
const keys = async (store: BlobStore) => (await store.list()).objects.map(object => object.key);

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
/** Check a JWS's ES256 signature against the key in its header, or the one given. */
async function verify(jwt: string, jwk?: JsonWebKey) {
	const [h, p, s] = jwt.split('.');
	const header = decode(h);
	const key = await crypto.subtle.importKey('jwk', jwk ?? header.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
	const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${p}`));
	return { ok, header, payload: decode(p) };
}

/** A PDS and authorization server that insist on DPoP nonces, as Bluesky's do. */
function network(options: { refresh?: 'ok' | 'invalid_grant'; putStatus?: number; expiresIn?: number } = {}) {
	const calls: { url: string; init?: RequestInit; form?: URLSearchParams; json?: Record<string, unknown> }[] = [];
	let refreshCount = 0;
	/** Access tokens the PDS no longer takes. */
	const expired = new Set<string>();
	const fetcher = async (url: string, init: RequestInit = {}) => {
		const form = init.body instanceof URLSearchParams ? init.body : undefined;
		const json = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
		calls.push({ url, init, form, json });
		const headers = new Headers(init.headers);
		if (url.startsWith('https://cloudflare-dns.com/')) return Response.json({ Status: 0, Answer: [{ type: 16, data: `"did=${DID}"` }] });
		if (url === `https://plc.directory/${DID}`) return Response.json({ id: DID, alsoKnownAs: [`at://${HANDLE}`], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] });
		if (url === `${PDS}/.well-known/oauth-protected-resource`) return Response.json({ resource: PDS, authorization_servers: [AS] });
		if (url === `${AS}/.well-known/oauth-authorization-server`) return Response.json({
			issuer: AS, authorization_endpoint: `${AS}/oauth/authorize`, token_endpoint: `${AS}/oauth/token`, pushed_authorization_request_endpoint: `${AS}/oauth/par`, revocation_endpoint: `${AS}/oauth/revoke`,
			dpop_signing_alg_values_supported: ['ES256'], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], scopes_supported: ['atproto', 'transition:generic'], authorization_response_iss_parameter_supported: true
		});
		if (url.startsWith(AS + '/oauth/')) {
			const proof = decode(headers.get('dpop')!.split('.')[1]);
			if (proof.nonce !== 'as-nonce') return Response.json({ error: 'use_dpop_nonce' }, { status: 400, headers: { 'dpop-nonce': 'as-nonce' } });
			if (url.endsWith('/par')) return Response.json({ request_uri: 'urn:ietf:params:oauth:request_uri:abc', expires_in: 300 }, { status: 201, headers: { 'dpop-nonce': 'as-nonce' } });
			if (url.endsWith('/revoke')) return new Response(null, { status: 200, headers: { 'dpop-nonce': 'as-nonce' } });
			if (form?.get('grant_type') === 'refresh_token') {
				refreshCount++;
				if (options.refresh === 'invalid_grant') return Response.json({ error: 'invalid_grant' }, { status: 400, headers: { 'dpop-nonce': 'as-nonce' } });
				return Response.json({ access_token: `access-${refreshCount + 1}`, refresh_token: `refresh-${refreshCount + 1}`, token_type: 'DPoP', expires_in: 900, scope: BLUESKY_SCOPE, sub: DID }, { headers: { 'dpop-nonce': 'as-nonce' } });
			}
			return Response.json({ access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'DPoP', expires_in: options.expiresIn ?? 900, scope: BLUESKY_SCOPE, sub: form?.get('code') === 'other' ? 'did:plc:zzzzzzzzzzzzzzzzzzzzzzzz' : DID }, { headers: { 'dpop-nonce': 'as-nonce' } });
		}
		if (url.startsWith(PDS + '/xrpc/')) {
			if (headers.get('authorization')?.startsWith('Bearer ')) return Response.json({ uri: 'at://x', cid: 'cid-password' });
			const proof = decode(headers.get('dpop')!.split('.')[1]);
			if (proof.nonce !== 'pds-nonce') return Response.json({ error: 'use_dpop_nonce' }, { status: 401, headers: { 'dpop-nonce': 'pds-nonce', 'www-authenticate': 'DPoP error="use_dpop_nonce"' } });
			if (expired.has(headers.get('authorization')!.replace('DPoP ', ''))) return Response.json({ error: 'invalid_token' }, { status: 401, headers: { 'dpop-nonce': 'pds-nonce' } });
			if (options.putStatus) return Response.json({ error: 'Forbidden' }, { status: options.putStatus, headers: { 'dpop-nonce': 'pds-nonce' } });
			return Response.json({ uri: 'at://x', cid: 'cid-1' }, { headers: { 'dpop-nonce': 'pds-nonce' } });
		}
		if (url.startsWith('https://bsky.social/xrpc/com.atproto.repo.') && headers.get('authorization') === 'Bearer password-jwt') return Response.json({ uri: 'at://x', cid: 'cid-password' });
		if (url === 'https://bsky.social/xrpc/com.atproto.server.createSession') return Response.json({ did: DID, handle: HANDLE, accessJwt: 'password-jwt' });
		throw new Error('Unexpected fetch ' + url);
	};
	return { fetcher, calls, expired, refreshes: () => refreshCount };
}

const config = (store: ReturnType<typeof bucket>) => blueskyOAuthConfig(`${SITE}/`, store, HANDLE)!;

async function connected(options: Parameters<typeof network>[0] = {}) {
	const store = bucket(), oauth = config(store), net = network(options);
	const page = new URL(await startConnect(oauth, 'browser-1', net.fetcher));
	const par = net.calls.filter(call => call.url === `${AS}/oauth/par`).at(-1)!.form!;
	const query = new URLSearchParams({ state: par.get('state')!, iss: AS, code: 'code-1' });
	await finishConnect(oauth, query, 'browser-1', net.fetcher);
	return { store, oauth, net, page, par };
}

test('client metadata is a confidential, DPoP-bound web client with a stable key', async () => {
	const store = bucket(), oauth = config(store);
	expect(oauth.clientId).toBe(`${SITE}/oauth/bluesky/client-metadata.json`);
	const meta = await clientMetadata(oauth);
	expect(meta).toMatchObject({ client_id: oauth.clientId, redirect_uris: [CALLBACK], token_endpoint_auth_method: 'private_key_jwt', dpop_bound_access_tokens: true, grant_types: ['authorization_code', 'refresh_token'] });
	expect(String(meta.scope).split(' ')).toContain('atproto');
	const [key] = (meta.jwks as { keys: JsonWebKey[] }).keys;
	expect(key).not.toHaveProperty('d');
	expect((await clientMetadata(oauth)).jwks).toEqual(meta.jwks);
});

test('connecting resolves the handle, pushes a PKCE request with DPoP, and checks the account', async () => {
	const { store, oauth, net, page, par } = await connected();
	expect(page.origin + page.pathname).toBe(`${AS}/oauth/authorize`);
	expect(page.searchParams.get('request_uri')).toBe('urn:ietf:params:oauth:request_uri:abc');
	expect(par.get('code_challenge_method')).toBe('S256');
	expect(par.get('scope')).toBe(BLUESKY_SCOPE);
	expect(par.get('login_hint')).toBe(HANDLE);
	// The client assertion is signed by the published key, for this server.
	const meta = await clientMetadata(oauth);
	const assertion = await verify(par.get('client_assertion')!, (meta.jwks as { keys: JsonWebKey[] }).keys[0]);
	expect(assertion.ok).toBe(true);
	expect(assertion.payload).toMatchObject({ iss: oauth.clientId, sub: oauth.clientId, aud: AS });
	// The first PAR got a nonce challenge; the retry carried it.
	const parCalls = net.calls.filter(call => call.url === `${AS}/oauth/par`);
	expect(parCalls).toHaveLength(2);
	const proof = await verify(new Headers(parCalls[1].init!.headers).get('dpop')!);
	expect(proof.ok).toBe(true);
	expect(proof.header.typ).toBe('dpop+jwt');
	expect(proof.payload).toMatchObject({ htm: 'POST', htu: `${AS}/oauth/par`, nonce: 'as-nonce' });
	// The code exchange proves the verifier, and the session is stored.
	const token = net.calls.find(call => call.form?.get('grant_type') === 'authorization_code')!.form!;
	expect(await sha256(token.get('code_verifier')!)).toBe(par.get('code_challenge')!);
	expect(await connectionStatus(oauth, true)).toMatchObject({ connected: true, handle: HANDLE, did: DID, passwordFallback: true });
	expect((await keys(store)).some(key => key.includes('/pending/'))).toBe(false);
});

test('a sign-in only finishes in the browser that started it, from the right server, for the right account', async () => {
	const store = bucket(), oauth = config(store), net = network();
	const start = async () => { await startConnect(oauth, 'browser-1', net.fetcher, 1_000); return net.calls.filter(call => call.url === `${AS}/oauth/par`).at(-1)!.form!.get('state')!; };
	await expect(finishConnect(oauth, new URLSearchParams({ state: await start(), iss: AS, code: 'c' }), 'browser-2', net.fetcher, 2_000)).rejects.toThrow('browser');
	await expect(finishConnect(oauth, new URLSearchParams({ state: await start(), iss: 'https://elsewhere.example.net', code: 'c' }), 'browser-1', net.fetcher, 2_000)).rejects.toThrow('wrong server');
	await expect(finishConnect(oauth, new URLSearchParams({ state: await start(), iss: AS, code: 'other' }), 'browser-1', net.fetcher, 2_000)).rejects.toThrow('different account');
	const state = await start();
	await expect(finishConnect(oauth, new URLSearchParams({ state, iss: AS, code: 'c' }), 'browser-1', net.fetcher, 20 * 60_000)).rejects.toThrow('expired');
	// Used once, even when it failed.
	await expect(finishConnect(oauth, new URLSearchParams({ state, iss: AS, code: 'c' }), 'browser-1', net.fetcher, 2_000)).rejects.toThrow('expired');
	expect((await connectionStatus(oauth, false)).connected).toBe(false);
});

const post = { url: `${SITE}/2026/11/18/note`, text: 'Hello', published: '2026-11-18T12:00:00Z', idempotencyKey: 'k' };

test('syndication posts with DPoP-bound OAuth tokens when connected', async () => {
	const { oauth, net } = await connected();
	const before = net.calls.length;
	const url = await sendToBluesky({ service: 'https://bsky.social', identifier: HANDLE, password: 'app-password', oauth }, post, net.fetcher);
	expect(url).toStartWith(`https://bsky.app/profile/${HANDLE}/post/`);
	const sent = net.calls.slice(before);
	expect(sent.some(call => call.url.endsWith('createSession'))).toBe(false);
	const put = sent.filter(call => call.url === `${PDS}/xrpc/com.atproto.repo.putRecord`).at(-1)!;
	const headers = new Headers(put.init!.headers);
	expect(headers.get('authorization')).toBe('DPoP access-1');
	const proof = await verify(headers.get('dpop')!);
	expect(proof.ok).toBe(true);
	expect(proof.payload).toMatchObject({ htm: 'POST', htu: `${PDS}/xrpc/com.atproto.repo.putRecord`, nonce: 'pds-nonce', ath: await sha256('access-1') });
	expect(put.json).toMatchObject({ repo: DID, collection: 'app.bsky.feed.post' });
	expect((await connectionStatus(oauth, true)).lastPostAt).toBeNumber();
});

test('an expired access token is refreshed once and the new refresh token kept', async () => {
	const { store, oauth, net } = await connected({ expiresIn: 1 });
	await sendToBluesky({ service: 'https://bsky.social', oauth }, post, net.fetcher);
	expect(net.refreshes()).toBe(1);
	const session = await (await store.get('bluesky-oauth/session.json'))!.json();
	expect(session).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
	const put = net.calls.filter(call => call.url === `${PDS}/xrpc/com.atproto.repo.putRecord`).at(-1)!;
	expect(new Headers(put.init!.headers).get('authorization')).toBe('DPoP access-2');
});

test('a refused refresh marks the session for reconnecting and falls back to the app password', async () => {
	const { oauth, net } = await connected({ expiresIn: 1, refresh: 'invalid_grant' });
	const url = await sendToBluesky({ service: 'https://bsky.social', identifier: HANDLE, password: 'app-password', oauth }, post, net.fetcher);
	expect(url).toStartWith(`https://bsky.app/profile/${HANDLE}/post/`);
	expect(net.calls.some(call => call.url.endsWith('createSession'))).toBe(true);
	const status = await connectionStatus(oauth, true);
	expect(status.connected).toBe(false);
	expect(status.broken?.reason).toContain('invalid_grant');
	expect(status.fallback?.reason).toContain('invalid_grant');
	// Without an app password the send stops with a clear reason.
	await expect(sendToBluesky({ service: 'https://bsky.social', oauth }, post, net.fetcher)).rejects.toThrow('reconnecting');
});

test('a post OAuth is refused for is sent again with the app password, to the same record', async () => {
	const { oauth, net } = await connected({ putStatus: 403 });
	await sendToBluesky({ service: 'https://bsky.social', identifier: HANDLE, password: 'app-password', oauth }, post, net.fetcher);
	const puts = net.calls.filter(call => call.url.endsWith('/xrpc/com.atproto.repo.putRecord'));
	expect(new Headers(puts.at(-1)!.init!.headers).get('authorization')).toBe('Bearer password-jwt');
	expect(puts.at(-1)!.json!.rkey).toBe(puts[0].json!.rkey);
	expect((await connectionStatus(oauth, true)).fallback?.reason).toContain('403');
});

test('two sends holding the same expired token refresh once, and the second uses the new one', async () => {
	const { store, oauth, net } = await connected();
	const first = (await oauthAgent(oauth, net.fetcher))!, second = (await oauthAgent(oauth, net.fetcher))!;
	net.expired.add('access-1');
	const put = (agent: typeof first) => agent.fetch(`${PDS}/xrpc/com.atproto.repo.putRecord`, { method: 'POST', body: '{}' });
	expect((await put(first)).status).toBe(200);
	// The second still holds refresh-1, which is spent: it must take what the first stored.
	expect((await put(second)).status).toBe(200);
	expect(net.refreshes()).toBe(1);
	expect(net.calls.filter(call => call.form?.get('grant_type') === 'refresh_token').map(call => call.form!.get('refresh_token'))).toEqual(['refresh-1']);
	expect(new Headers(net.calls.at(-1)!.init!.headers).get('authorization')).toBe('DPoP access-2');
	expect(await (await store.get('bluesky-oauth/session.json'))!.json()).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
});

test('a session for one account is never used after settings name another', async () => {
	const { store, net } = await connected();
	const other = blueskyOAuthConfig(`${SITE}/`, store, 'other.example.com')!;
	const before = net.calls.length;
	await sendToBluesky({ service: 'https://bsky.social', identifier: 'other.example.com', password: 'app-password', oauth: other }, post, net.fetcher);
	const sent = net.calls.slice(before);
	expect(sent.some(call => call.url.startsWith(PDS))).toBe(false);
	expect(sent.some(call => call.url.endsWith('createSession') && call.json!.identifier === 'other.example.com')).toBe(true);
	const status = await connectionStatus(other, true);
	expect(status.connected).toBe(false);
	expect(status.broken?.reason).toContain('connected as owner.example.com');
	await expect(sendToBluesky({ service: 'https://bsky.social', oauth: other }, post, net.fetcher)).rejects.toThrow('Connect again');
	// The same account named by its DID is the same account.
	expect((await connectionStatus(blueskyOAuthConfig(`${SITE}/`, store, DID)!, true)).connected).toBe(true);
});

test('disconnecting revokes the refresh token and forgets the session', async () => {
	const { oauth, net } = await connected();
	await disconnect(oauth, net.fetcher);
	expect(net.calls.at(-1)!.form?.get('token')).toBe('refresh-1');
	expect((await connectionStatus(oauth, true)).connected).toBe(false);
});


test('the plugin serves the client metadata and offers the connection to the account page', async () => {
	const net = network();
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		// The public-only fetcher looks each host up first; the handle's own TXT lookup goes to the stand-in network.
		if (url.hostname === 'cloudflare-dns.com' && url.searchParams.get('type') !== 'TXT') return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'AAAA' ? [] : [{ type: 1, data: '93.184.216.34' }] });
		return net.fetcher(url.href, init);
	}) as typeof globalThis.fetch;
	const kit = await createKit({ me: `${SITE}/`, platform: memoryPlatform(), fetch, plugins: [blueskySyndicator({ identifier: `@${HANDLE}` })] });
	const served = (await kit.fetch(new Request(`${SITE}/oauth/bluesky/client-metadata.json`)))!;
	expect(served.headers.get('access-control-allow-origin')).toBe('*');
	expect(await served.json()).toMatchObject({ client_id: `${SITE}/oauth/bluesky/client-metadata.json`, client_name: 'example.com', redirect_uris: [CALLBACK] });
	const [connection] = kit.all(CONNECTIONS);
	expect(await connection.status()).toEqual({ connected: false });
	const page = new URL(await connection.connect('browser-1'));
	expect(page.origin).toBe(AS);
	const state = net.calls.filter(call => call.url === `${AS}/oauth/par`).at(-1)!.form!.get('state')!;
	// A refusal the owner can act on arrives as a sentence, not as an internal error type.
	await expect(connection.finish(new URLSearchParams({ state, iss: AS, code: 'other' }), 'browser-1')).rejects.toMatchObject({ name: 'DeliveryError', message: 'Bluesky signed in a different account' });
	await connection.connect('browser-1');
	const again = net.calls.filter(call => call.url === `${AS}/oauth/par`).at(-1)!.form!.get('state')!;
	await connection.finish(new URLSearchParams({ state: again, iss: AS, code: 'c' }), 'browser-1');
	expect(await connection.status()).toMatchObject({ connected: true, account: HANDLE, accountUrl: `https://bsky.app/profile/${HANDLE}` });
	await connection.disconnect();
	expect(await connection.status()).toEqual({ connected: false });

	// With signing in turned off there is no connection and no client document, and an app password is required.
	const plain = await createKit({ me: `${SITE}/`, platform: memoryPlatform(), plugins: [blueskySyndicator({ identifier: HANDLE, password: 'app-password', signIn: false })] });
	expect(plain.all(CONNECTIONS)).toEqual([]);
	expect(await plain.fetch(new Request(`${SITE}/oauth/bluesky/client-metadata.json`))).toBeUndefined();
	await expect(createKit({ me: `${SITE}/`, platform: memoryPlatform(), plugins: [blueskySyndicator({ identifier: HANDLE, signIn: false })] })).rejects.toThrow('app password');
	await expect(createKit({ me: `${SITE}/`, platform: memoryPlatform(), plugins: [blueskySyndicator({ identifier: 'not a handle' })] })).rejects.toThrow('handle');
});
