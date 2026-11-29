# @otso/plugin-indieauth

An [IndieAuth](https://indieauth.spec.indieweb.org/) server for one person's site. You sign in to apps with your own address; the site asks you, with a passkey, and gives the app a token you can take away again.

```ts
indieauth({ name: 'Your Name', setupToken: process.env.AUTH_SETUP_TOKEN })
```

It takes the auth slot, so the Micropub plugin and the others check tokens here directly. Use it instead of `@otso/plugin-auth-introspection`, not alongside it.

## Setting up

1. Choose a long random setup token and pass it as `setupToken`.
2. Open `/account` on your site, enter the token and add your first passkey. The token only works while there is no passkey, so remove the setting afterwards.
3. Tell apps where to find the server, in your home page's `<head>`:

```html
<link rel="indieauth-metadata" href="/.well-known/oauth-authorization-server">
<link rel="authorization_endpoint" href="/auth">
<link rel="token_endpoint" href="/auth/token">
```

Add a second passkey from another device soon after. There is no password and no recovery by email: with every passkey lost, the way back in is to set a new `setupToken` and clear the stored passkeys.

## What it serves

| Path | For |
| --- | --- |
| `/account` | You: sign in, approve an app, see and remove apps and passkeys, make a token for a script. Change it with `accountPath`. |
| `/auth/connections` | You: accounts on other services that plugins offer to connect, such as Mastodon. The service sends you back to `/auth/connections/<id>/callback`. |
| `/auth` | Apps send you here to ask for access. |
| `/auth/token` | Apps trade a code for a token, and renew it with a refresh token. |
| `/auth/revoke` | Apps give a token back. |
| `/auth/introspect` | Another server of yours checks a token. Only with `introspectionToken` set, and only for a caller that sends it. |
| `/.well-known/oauth-authorization-server` | Discovery. |

## Connected accounts

A plugin can offer an account to connect by signing in on the other service, through the `connections` slot in `@otso/core`. The account page lists each one with Connect and Disconnect. Starting needs your session, your site's `Origin` and the CSRF token, and sets a short-lived cookie so only the browser that started can finish. `@otso/plugin-syndicate-mastodon` and `@otso/plugin-syndicate-bluesky` use it.

## How it is careful

- Apps must use PKCE (S256), and a code works once, for the app and address it was made for.
- An app on another origin has to list its return address on its own page (`rel="redirect_uri"`) or in a client metadata document. Custom app addresses such as `myapp://callback` are allowed when declared; script, data and file addresses never are.
- You can untick scopes before allowing. Scopes are `profile`, `read`, `create`, `update`, `delete`, `draft` and `media`.
- Access tokens last `tokenDays` (30 by default) and are stored only as hashes, as are sessions and refresh tokens. A refresh token is replaced each time it is used.
- Your own actions need the session cookie, your site's own `Origin` and a CSRF token.
- Repeated attempts are slowed down. Set `clientIpHeader` to the header your host puts the visitor's address in (`cf-connecting-ip` on Cloudflare) so one visitor cannot slow down another.

## Where it keeps things

Everything is one small document in the platform's `auth` blob store, changed with conditional writes, so it runs wherever the other plugins do and needs no database. Keep that store private.

## Not here

Signing in to a preview deployment through the production site.

A plugin can name a resource clients sign in for, through the `protected-resources` slot; a client that names it and asks for no scopes is offered that resource's. `@otso/plugin-mcp` does this for its endpoint.

## Tests

```sh
bun test
```

The state and protocol tests use a software authenticator that signs real ES256 passkey responses. The account page was also driven in Chromium with a virtual authenticator, from first setup to an app receiving its token, and through connecting and disconnecting an account against a stand-in Mastodon server. It has not been used with a hardware key or a phone from this repository.
