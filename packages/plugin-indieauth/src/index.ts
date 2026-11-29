/**
 * An IndieAuth server for one person's site. The owner signs in with a passkey, approves
 * apps on an account page, and the server issues and checks access tokens. It takes the auth
 * slot, so Micropub and the other plugins check tokens here without a network call.
 */
import { AUTH, CONNECTIONS, PROTECTED_RESOURCES, authorize, definePlugin, safePublicFetch, scopedFetcher, type PublicFetcher } from '@otso/core';
import { ACCOUNT_CSP, ACCOUNT_CSS, ACCOUNT_JS, accountPage } from './account';
import { AUTH_SCOPES, type AuthSettings } from './contracts';
import { createConnectionsHandler } from './connections';
import { createIndieAuthHandler } from './protocol';
import { IndieAuthState } from './state';
import { blobStateStorage } from './storage';

export * from './contracts';
export { createIndieAuthHandler, type HandlerConfig } from './protocol';
export { IndieAuthState, type StateStorage, type WebAuthn } from './state';
export { blobStateStorage } from './storage';
export { validateClient } from './clients';
export { accountPage } from './account';
export { createConnectionsHandler, type ConnectionsConfig } from './connections';

export interface IndieAuthSettings {
	name: string;
	setupToken?: string;
	introspectionToken?: string;
	tokenDays: number;
	accountPath: string;
	clientIpHeader?: string;
}

const PATHS = ['/auth', '/auth/*', '/.well-known/oauth-authorization-server'];

export const indieauth = definePlugin<IndieAuthSettings>({
	manifest: {
		id: 'indieauth', kind: 'auth', version: '0.1.0', name: 'IndieAuth server',
		description: 'Lets you sign in to apps with your own site. You sign in here with a passkey, approve each app, and can remove its access at any time.',
		// App pages are read from wherever the app lives, to check where it may send you back.
		capabilities: ['blob:auth', 'net:*', 'secrets:read', 'cron'],
		settings: {
			name: { type: 'string', title: 'Your name', description: 'Shown on the account page and in the passkey prompt.' },
			setupToken: { type: 'secret', title: 'Setup token', optional: true, description: 'A long random value you choose. It lets you add your first passkey, and nothing after that. Remove it once you have a passkey.' },
			introspectionToken: { type: 'secret', title: 'Introspection credential', optional: true, description: 'Lets another server of yours check tokens at /auth/introspect. Leave empty when only this site uses them.' },
			tokenDays: { type: 'number', title: 'Days an access token lasts', default: 30 },
			accountPath: { type: 'string', title: 'Account page path', default: '/account' },
			clientIpHeader: { type: 'string', title: 'Visitor address header', optional: true, description: 'The request header your host sets to the visitor\'s address, such as cf-connecting-ip on Cloudflare. Used to slow down repeated attempts.' }
		},
		provides: { slots: ['auth'], routes: [...PATHS, '/account'], indieauth: ['authorization_endpoint', 'token_endpoint', 'introspection_endpoint', 'revocation_endpoint'], scopes: [...AUTH_SCOPES] }
	},
	setup(kit) {
		const { name, setupToken, introspectionToken, tokenDays, accountPath, clientIpHeader } = kit.settings;
		if (!/^\/[A-Za-z0-9/_-]*$/.test(accountPath) || accountPath.startsWith('/auth')) throw new Error('indieauth accountPath must be a path outside /auth, such as /account');
		if (!Number.isInteger(tokenDays) || tokenDays < 1 || tokenDays > 90) throw new Error('indieauth tokenDays must be between 1 and 90');
		if (setupToken !== undefined && setupToken.length < 16) throw new Error('indieauth setupToken must be at least 16 characters');
		const settings: AuthSettings = { issuer: kit.origin + '/', me: kit.me, rpID: new URL(kit.origin).hostname, rpName: name, tokenTTL: tokenDays * 86400, setupToken };
		const state = new IndieAuthState(blobStateStorage(kit.blob('auth')), settings);
		const publicFetch: PublicFetcher = (url, init) => safePublicFetch(url, init, ((input: RequestInfo | URL, options?: RequestInit) => kit.fetch(String(input), options)) as typeof fetch);
		const handler = createIndieAuthHandler({
			settings, store: state, accountPath, introspectionToken, clientIpHeader,
			// Read at request time, so plugins listed after this one are included. Only scopes this server knows are offered.
			get resourceScopes() { return Object.fromEntries(kit.all(PROTECTED_RESOURCES).map(({ resource, scopes }) => [resource, scopes.filter(scope => (AUTH_SCOPES as readonly string[]).includes(scope))])); }
		}, { publicFetch });

		kit.route(['GET', 'POST', 'OPTIONS'], '/auth', handler);
		kit.route(['GET', 'POST', 'OPTIONS'], '/auth/*', handler);
		kit.route(['GET', 'OPTIONS'], '/.well-known/oauth-authorization-server', handler);
		const asset = (body: string, type: string) => () => new Response(body, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' } });
		// Accounts on other services that plugins offer to connect by signing in there.
		const connections = createConnectionsHandler({ origin: kit.origin, accountPath, store: state, connections: () => kit.all(CONNECTIONS), clientIpHeader });
		kit.route(['GET', 'POST'], '/auth/connections', connections);
		kit.route('GET', '/auth/connections/*', connections);
		kit.route('GET', '/auth/account.js', asset(ACCOUNT_JS, 'text/javascript'));
		kit.route('GET', '/auth/account.css', asset(ACCOUNT_CSS, 'text/css'));
		kit.route('GET', accountPath, () => new Response(accountPage(name), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': ACCOUNT_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } }));

		// Tokens issued here are checked here, in the same store, with no request to anywhere.
		kit.provide(AUTH, {
			authorize: (request, scope, options = {}) => authorize(request, scope, { me: kit.me, introspectionEndpoint: `${kit.origin}/auth/introspect`, introspect: token => state.invoke('introspectToken', { token }) },
				scopedFetcher(options.fetcher ?? ((url, init) => kit.fetch(url, init)), options.signal), options.bodyToken)
		});
		// Expired sessions, codes and tokens are dropped whenever the state is used, and hourly besides.
		kit.task('tidy', { everyMinutes: 60 }, async () => { await state.alarm(); });
	}
});
export default indieauth;
