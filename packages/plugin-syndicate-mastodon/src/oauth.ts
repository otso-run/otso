/**
 * Mastodon sign-in (OAuth) for posting, so no access token has to be pasted into settings.
 *
 * - Mastodon has no central server, so the site registers itself as an app on the
 *   instance it posts to (`POST /api/v1/apps`), once per instance and callback address,
 *   and keeps the client id and secret in the private state store under `mastodon-oauth/apps/`.
 * - The owner connects once from their account page: `startConnect` sends them to the
 *   instance's authorization page (authorization code + PKCE), and `finishConnect` exchanges
 *   the code, reads which account approved, and stores the session.
 * - `mastodonCredentials` hands a send a token. It prefers the connection and falls back to
 *   the access token from settings when there is no connection or the instance stops
 *   accepting it, and notes why so the account page can show it.
 *
 * Mastodon access tokens do not expire, so there is nothing to refresh: a token works
 * until the owner disconnects here or revokes the app on the instance.
 *
 * Every address is checked with `publicUrl` and fetched through a public-only fetcher, so
 * an instance name can never point the host at a private or literal address.
 */
import { DeliveryError, connectionCallback, publicUrl, randomToken, safePublicFetch, sha256, type BlobStore, type PublicFetcher } from '@otso/core';

/**
 * Asked for: posting and photo uploads, favouriting and boosting (with search, to find a
 * post by its address), plus reading the account's own posts and favourites, which the
 * importer (PESOS) needs. Nothing else on the account.
 */
export const MASTODON_SCOPE = 'read:accounts read:statuses read:favourites read:search write:statuses write:media write:favourites';
const PREFIX = 'mastodon-oauth/';
const SESSION = PREFIX + 'session.json';
const USAGE = PREFIX + 'usage.json';
const pendingKey = async (state: string) => `${PREFIX}pending/${await sha256(state)}.json`;
// The scopes are part of the key: an app registered for fewer scopes cannot be asked for more, so a wider set registers anew.
const appKey = async (config: MastodonOAuthConfig) => `${PREFIX}apps/${await sha256(`${config.instance} ${config.redirectUri} ${MASTODON_SCOPE}`)}.json`;
const PENDING_TTL = 10 * 60_000;

export interface MastodonOAuthConfig {
	/** The private store the app registration and the session are kept in. */
	state: BlobStore;
	/** The instance's HTTPS origin, such as https://mastodon.example. */
	instance: string;
	/** The site's own origin, shown to the instance as the app's website. */
	origin: string;
	redirectUri: string;
}

/** The instance a typed or configured value names, as a public HTTPS origin; undefined if it isn't one. */
export function instanceOrigin(value: string | undefined): string | undefined {
	const text = value?.trim();
	if (!text || text.length > 300) return;
	try {
		const url = publicUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`);
		if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return;
		return url.origin;
	} catch { return; }
}

export function mastodonOAuthConfig(me: string, state: BlobStore | undefined, instance: string | undefined): MastodonOAuthConfig | undefined {
	const host = instanceOrigin(instance);
	if (!state || !host) return;
	let origin: string;
	try { origin = new URL(me).origin; } catch { return; }
	if (!origin.startsWith('https://')) return;
	return { state, instance: host, origin, redirectUri: connectionCallback(origin, 'mastodon') };
}

/** Thrown when the instance refuses the OAuth token, so a send can use the token from settings. */
export class MastodonOAuthRefused extends Error {
	constructor(message: string, public readonly status: number) { super(message); this.name = 'MastodonOAuthRefused'; }
}

interface App { clientId: string; clientSecret: string; createdAt: number }
interface Pending { verifier: string; binding: string; clientId: string; clientSecret: string; createdAt: number }
interface StoredSession {
	instance: string; clientId: string; clientSecret: string; accessToken: string; scope: string;
	account: { id: string; acct: string; url?: string };
	connectedAt: number;
	/** Set when the instance refused the token; the owner reconnects. */
	broken?: { at: number; reason: string };
}
interface Usage { lastPostAt?: number; fallback?: { at: number; reason: string } }

/** What the account page shows. Never includes the token or the client secret. */
export interface MastodonConnection {
	connected: boolean;
	/** The instance's host, such as mastodon.example. */
	instance: string;
	/** The account that approved, as user@host. */
	account?: string;
	accountUrl?: string;
	scope?: string;
	connectedAt?: number;
	/** The last post sent with OAuth. */
	lastPostAt?: number;
	/** The last time a send used the token from settings instead, and why. */
	fallback?: { at: number; reason: string };
	/** Set when the connection needs making again. */
	broken?: { at: number; reason: string };
	tokenFallback: boolean;
}

async function readJson<T>(bucket: BlobStore, key: string): Promise<{ value: T; etag: string } | undefined> {
	const object = await bucket.get(key);
	if (!object) return;
	try { return { value: await object.json<T>(), etag: object.etag }; } catch { return; }
}

const form = (fetcher: PublicFetcher, url: string, params: Record<string, string>) =>
	fetcher(url, { method: 'POST', redirect: 'manual', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });

async function body(response: Response): Promise<Record<string, unknown>> {
	try { const value = await response.json(); return value && typeof value === 'object' ? value as Record<string, unknown> : {}; } catch { return {}; }
}

/** The session, when it belongs to the configured instance. A session for another instance is as good as none. */
async function session(config: MastodonOAuthConfig): Promise<{ value: StoredSession; etag: string } | undefined> {
	const stored = await readJson<StoredSession>(config.state, SESSION);
	return stored?.value.instance === config.instance && typeof stored.value.accessToken === 'string' ? stored : undefined;
}

/** The app registered on this instance for this site, made on first use and kept. */
async function registeredApp(config: MastodonOAuthConfig, fetcher: PublicFetcher, now: number): Promise<App> {
	const key = await appKey(config);
	const stored = await readJson<App>(config.state, key);
	if (stored?.value.clientId && stored.value.clientSecret) return stored.value;
	const host = new URL(config.instance).host;
	const response = await fetcher(`${config.instance}/api/v1/apps`, {
		method: 'POST', redirect: 'manual', headers: { accept: 'application/json', 'content-type': 'application/json' },
		body: JSON.stringify({ client_name: new URL(config.origin).host, redirect_uris: config.redirectUri, scopes: MASTODON_SCOPE, website: config.origin })
	});
	const created = await body(response);
	if (!response.ok || typeof created.client_id !== 'string' || typeof created.client_secret !== 'string') throw new DeliveryError(`${host} did not register this site as an app (HTTP ${response.status})`, response.status >= 500 || response.status === 429);
	const app: App = { clientId: created.client_id, clientSecret: created.client_secret, createdAt: now };
	await config.state.put(key, JSON.stringify(app));
	return app;
}

/**
 * Begin connecting: returns the instance's authorization page to send the owner to.
 * `binding` is a random value also set as a cookie, so only this browser can finish.
 */
export async function startConnect(config: MastodonOAuthConfig, binding: string, fetcher: PublicFetcher = safePublicFetch, now = Date.now()): Promise<string> {
	const app = await registeredApp(config, fetcher, now);
	const state = randomToken(), verifier = randomToken(48);
	const pending: Pending = { verifier, binding: await sha256(binding), clientId: app.clientId, clientSecret: app.clientSecret, createdAt: now };
	await config.state.put(await pendingKey(state), JSON.stringify(pending));
	const target = new URL(`${config.instance}/oauth/authorize`);
	for (const [key, value] of Object.entries({
		response_type: 'code', client_id: app.clientId, redirect_uri: config.redirectUri, scope: MASTODON_SCOPE, state,
		code_challenge: await sha256(verifier), code_challenge_method: 'S256'
	})) target.searchParams.set(key, value);
	return target.href;
}

const revoke = (config: MastodonOAuthConfig, stored: Pick<StoredSession, 'clientId' | 'clientSecret' | 'accessToken'>, fetcher: PublicFetcher) =>
	form(fetcher, `${config.instance}/oauth/revoke`, { client_id: stored.clientId, client_secret: stored.clientSecret, token: stored.accessToken }).then(() => undefined, () => undefined);

/** Finish connecting from the callback's query, and store the session. */
export async function finishConnect(config: MastodonOAuthConfig, query: URLSearchParams, binding: string | undefined, fetcher: PublicFetcher = safePublicFetch, now = Date.now()): Promise<MastodonConnection> {
	const host = new URL(config.instance).host;
	const state = query.get('state');
	if (!state || state.length > 200) throw new DeliveryError('The Mastodon sign-in has no state', false);
	const key = await pendingKey(state);
	const stored = await readJson<Pending>(config.state, key);
	// Single use, whatever happens next.
	await config.state.delete(key);
	if (!stored || now - stored.value.createdAt > PENDING_TTL) throw new DeliveryError('This Mastodon sign-in expired. Start again from your account page.', false);
	const pending = stored.value;
	if (!binding || await sha256(binding) !== pending.binding) throw new DeliveryError('Finish connecting in the browser that started it.', false);
	const error = query.get('error');
	if (error) throw new DeliveryError(error === 'access_denied' ? 'Mastodon access was not allowed.' : `${host} refused the sign-in (${error.slice(0, 80)}).`, false);
	const code = query.get('code');
	if (!code || code.length > 500) throw new DeliveryError('The Mastodon sign-in returned no code.', false);

	const response = await form(fetcher, `${config.instance}/oauth/token`, {
		grant_type: 'authorization_code', code, client_id: pending.clientId, client_secret: pending.clientSecret,
		redirect_uri: config.redirectUri, code_verifier: pending.verifier, scope: MASTODON_SCOPE
	});
	const token = await body(response);
	if (!response.ok) {
		// The instance no longer knows the app (wiped, or the app was deleted): register afresh next time.
		if (token.error === 'invalid_client') await config.state.delete(await appKey(config));
		throw new DeliveryError(`${host} refused the token request (${typeof token.error === 'string' ? token.error.slice(0, 80) : `HTTP ${response.status}`})`, response.status >= 500 || response.status === 429);
	}
	if (typeof token.access_token !== 'string' || String(token.token_type).toLowerCase() !== 'bearer') throw new DeliveryError('Invalid Mastodon token response', true);
	const fresh = { clientId: pending.clientId, clientSecret: pending.clientSecret, accessToken: token.access_token };
	const scope = typeof token.scope === 'string' ? token.scope : '';
	const granted = new Set(scope.split(/\s+/));
	if (!granted.has('write:statuses') && !granted.has('write')) {
		await revoke(config, fresh, fetcher);
		throw new DeliveryError('Mastodon did not allow posting.', false);
	}

	const who = await fetcher(`${config.instance}/api/v1/accounts/verify_credentials`, { redirect: 'manual', headers: { accept: 'application/json', authorization: `Bearer ${token.access_token}` } });
	const account = await body(who);
	if (!who.ok || typeof account.id !== 'string' || typeof account.username !== 'string') {
		await revoke(config, fresh, fetcher);
		throw new DeliveryError(`${host} did not say which account signed in`, who.status >= 500);
	}
	let url: string | undefined;
	try { if (typeof account.url === 'string') url = publicUrl(account.url).href; } catch { /* no link */ }

	// A reconnect replaces the earlier token: don't leave it valid on the instance.
	const previous = await session(config);
	if (previous && previous.value.accessToken !== token.access_token) await revoke(config, previous.value, fetcher);
	const next: StoredSession = { instance: config.instance, ...fresh, scope, account: { id: account.id, acct: `${account.username}@${host}`, ...(url ? { url } : {}) }, connectedAt: now };
	await config.state.put(SESSION, JSON.stringify(next));
	return connectionOf(config, next, (await readJson<Usage>(config.state, USAGE))?.value, false);
}

function connectionOf(config: MastodonOAuthConfig, stored: StoredSession | undefined, usage: Usage | undefined, tokenFallback: boolean): MastodonConnection {
	const instance = new URL(config.instance).host;
	if (!stored) return { connected: false, instance, tokenFallback, ...(usage?.fallback ? { fallback: usage.fallback } : {}) };
	return {
		connected: !stored.broken, instance, account: stored.account.acct, ...(stored.account.url ? { accountUrl: stored.account.url } : {}), scope: stored.scope, connectedAt: stored.connectedAt, tokenFallback,
		...(usage?.lastPostAt ? { lastPostAt: usage.lastPostAt } : {}), ...(usage?.fallback ? { fallback: usage.fallback } : {}), ...(stored.broken ? { broken: stored.broken } : {})
	};
}

export async function connectionStatus(config: MastodonOAuthConfig, tokenFallback: boolean): Promise<MastodonConnection> {
	const [stored, usage] = await Promise.all([session(config), readJson<Usage>(config.state, USAGE)]);
	return connectionOf(config, stored?.value, usage?.value, tokenFallback);
}

/** Forget the session, revoking its token on the instance first. */
export async function disconnect(config: MastodonOAuthConfig, fetcher: PublicFetcher = safePublicFetch): Promise<void> {
	const stored = await session(config);
	if (stored && !stored.value.broken) await revoke(config, stored.value, fetcher);
	await Promise.all([config.state.delete(SESSION), config.state.delete(USAGE)]);
}

async function noteUsage(config: MastodonOAuthConfig, change: Usage): Promise<void> {
	const usage = (await readJson<Usage>(config.state, USAGE))?.value ?? {};
	await config.state.put(USAGE, JSON.stringify({ ...usage, ...change })).catch(() => undefined);
}

/** How posting reaches Mastodon: the connection, the token from settings, or both. */
export interface MastodonAccount { instance: string; token?: string; oauth?: MastodonOAuthConfig }
/** What a request is sent with. */
export interface MastodonCredentials { instance: string; token: string; auth: 'oauth' | 'token' }

/** The credentials a send uses: the connection when there is one, otherwise the token from settings. */
export async function mastodonCredentials(account: MastodonAccount, now: () => number = Date.now, fetcher?: PublicFetcher): Promise<MastodonCredentials> {
	let reason: string | undefined;
	if (account.oauth) {
		const stored = await session(account.oauth);
		if (stored && !stored.value.broken) return { instance: account.oauth.instance, token: stored.value.accessToken, auth: 'oauth' };
		reason = stored?.value.broken?.reason;
	}
	return mastodonFallback(account, reason, now, fetcher);
}

/** Tokens from settings already checked against the connected account, so the check runs once. */
const checked = new WeakMap<MastodonAccount, string>();

/**
 * The token from settings must be for the account that was connected: taking over from the
 * connection must never move a post, or the rest of a thread, to another account. A token
 * that may not read its own account (it needs `read:accounts` or `profile`) can't be checked,
 * and is used as it always was.
 */
async function sameAccount(account: MastodonAccount, token: string, fetcher: PublicFetcher): Promise<void> {
	const stored = account.oauth ? await session(account.oauth) : undefined;
	if (!stored) return;
	const expected = `${stored.value.account.id} ${token}`;
	if (checked.get(account) === expected) return;
	const who = await fetcher(`${account.instance}/api/v1/accounts/verify_credentials`, { redirect: 'manual', headers: { accept: 'application/json', authorization: `Bearer ${token}` } });
	if (who.status === 401 || who.status === 403) { await who.body?.cancel().catch(() => undefined); return; }
	const found = await body(who);
	if (!who.ok || typeof found.id !== 'string') throw new DeliveryError('Mastodon did not say which account the access token is for', true);
	if (found.id !== stored.value.account.id) throw new DeliveryError(`The Mastodon access token in settings is for another account than the one connected (${stored.value.account.acct}). Connect again, or remove the token.`, false);
	checked.set(account, expected);
}

/** The token from settings after the connection could not be used, noting why. */
export async function mastodonFallback(account: MastodonAccount, reason: string | undefined, now: () => number = Date.now, fetcher?: PublicFetcher): Promise<MastodonCredentials> {
	if (!account.token?.trim()) throw new DeliveryError(reason ? `Mastodon needs reconnecting: ${reason}` : 'Mastodon is not connected', false);
	if (fetcher) await sameAccount(account, account.token, fetcher);
	if (reason && account.oauth) await noteUsage(account.oauth, { fallback: { at: now(), reason } });
	return { instance: account.instance, token: account.token, auth: 'token' };
}

/**
 * A fetcher for requests made with the OAuth token: a 401 or 403 becomes
 * `MastodonOAuthRefused`, so the caller can switch to the token from settings.
 */
export function refusable(fetcher: PublicFetcher): PublicFetcher {
	return async (url, init) => {
		const response = await fetcher(url, init);
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel().catch(() => undefined);
			throw new MastodonOAuthRefused(`Mastodon refused the OAuth token (HTTP ${response.status})`, response.status);
		}
		return response;
	};
}

/** After a refusal: a 401 means the token is gone for good, so the session is marked for reconnecting. */
export async function noteRefused(account: MastodonAccount, refusal: MastodonOAuthRefused, now: () => number = Date.now): Promise<void> {
	if (!account.oauth || refusal.status !== 401) return;
	const stored = await session(account.oauth);
	if (stored && !stored.value.broken) await account.oauth.state.put(SESSION, JSON.stringify({ ...stored.value, broken: { at: now(), reason: refusal.message } } satisfies StoredSession), { onlyIf: { etagMatches: stored.etag } }).catch(() => undefined);
}

/** Record that OAuth carried a post, so the account page shows it working. */
export async function notePosted(account: MastodonAccount, credentials: MastodonCredentials, now = Date.now()): Promise<void> {
	if (credentials.auth === 'oauth' && account.oauth) await noteUsage(account.oauth, { lastPostAt: now });
}
