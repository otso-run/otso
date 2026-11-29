# @otso/plugin-syndicate-mastodon

Sends posts to one Mastodon account: text with a link back, up to four photos with alt text, and threads as a reply chain. Needs `@otso/plugin-delivery`.

```ts
mastodonSyndicator({ instance: 'https://mastodon.example' })
```

## Connecting the account

**By signing in.** With `@otso/plugin-indieauth` in the same kit, your account page lists Mastodon under Connected accounts. Press Connect, approve on your instance, and you are sent back. Nothing is pasted anywhere. The site registers itself as an app on the instance the first time, asks for posting and photo uploads plus reading your own posts and favourites (so `@otso/plugin-import-social` can use the same connection), and keeps the token in the private `state` store. Disconnect revokes it on the instance.

**With an access token.** Pass `token`, made on your instance under Preferences, Development, New application, with `write:statuses` and `write:media`. Set `signIn: false` to offer only this.

With both, the connection is used and the token is the fallback: if the instance refuses the connection's token mid-send, the same post goes out with the access token under the same idempotency key, and the account page says the connection needs making again.

A retry reuses the same `Idempotency-Key`, which Mastodon honours for an hour. After 45 minutes without a known outcome the send stops for a person to check, so a slow failure can't post twice.

```sh
bun test
```
