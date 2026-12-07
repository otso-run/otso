/**
 * Checks access tokens with an IndieAuth server you already run somewhere else, through its
 * token introspection endpoint (RFC 7662, as IndieAuth uses it). The token must be active,
 * belong to this site's `me`, and carry the scope the request needs.
 */
import { AUTH, authorize, definePlugin, scopedFetcher } from '@otso/core';

export interface IntrospectionSettings { endpoint: string; token?: string }

export const introspectionAuth = definePlugin<IntrospectionSettings>({
	manifest: {
		id: 'auth-introspection', kind: 'auth', version: '0.1.0', name: 'Token introspection',
		description: 'Checks access tokens at an external IndieAuth token introspection endpoint.',
		// The endpoint's host comes from settings.
		capabilities: ['net:*', 'secrets:read'],
		settings: {
			endpoint: { type: 'url', title: 'Introspection endpoint', description: 'An https URL, such as https://auth.example.com/introspect.' },
			token: { type: 'secret', title: 'Introspection credential', optional: true, description: 'Sent as a Bearer token when the endpoint asks resource servers to sign in.' }
		},
		provides: { slots: ['auth'] }
	},
	setup(kit) {
		const { endpoint, token } = kit.settings;
		if (new URL(endpoint).protocol !== 'https:') throw new Error('auth-introspection endpoint must be https');
		kit.provide(AUTH, {
			authorize: (request, scope, options = {}) => authorize(request, scope, { me: kit.me, introspectionEndpoint: endpoint, introspectionToken: token },
				scopedFetcher(options.fetcher ?? ((url, init) => kit.fetch(url, init)), options.signal), options.bodyToken)
		});
	}
});
export default introspectionAuth;
