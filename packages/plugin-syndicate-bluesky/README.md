# @otso/plugin-syndicate-bluesky

Sends posts to one Bluesky account: text with a link back, links and mentions as facets, up to four photos with alt text, and threads as a reply chain. Needs `@otso/plugin-delivery`.

```ts
blueskySyndicator({ identifier: 'you.example.com' })
```

## Connecting the account

**By signing in.** With `@otso/plugin-indieauth` in the same kit, your account page lists Bluesky under Connected accounts. Press Connect, approve on your account's server, and you are sent back. The site is its own OAuth client, as the [AT Protocol OAuth profile](https://atproto.com/specs/oauth) describes: it serves a client document at `/oauth/bluesky/client-metadata.json`, signs its requests with a key it makes and keeps in the private `state` store, and gets tokens bound to a second key (DPoP), so a copied token is no use elsewhere. It asks only to create and update posts and upload images. It finds your server from your handle, so a self-hosted account needs no `service` setting. Tokens are renewed as they expire; Disconnect revokes them.

**With an app password.** Pass `password`, from Settings, Privacy and security, App passwords, never the account password. Set `service` when the account lives on another AT Protocol server, and `signIn: false` to offer only this.

With both, the connection is used and the app password is the fallback: if the connection is refused, the same record is written with the app password, and the account page says the connection needs making again.

Each post is written under a record key worked out from the post itself, so a retry rewrites the same record. Photos over Bluesky's 1 MB limit are shrunk when the platform has an image resizer, and refused otherwise.

```sh
bun test
```
