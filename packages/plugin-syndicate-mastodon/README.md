# @otso/plugin-syndicate-mastodon

Sends posts to one Mastodon account: text with a link back, up to four photos with alt text, and threads as a reply chain. Needs `@otso/plugin-delivery`.

```ts
mastodonSyndicator({ instance: 'https://mastodon.example', token: '...' })
```

Make the token on your instance under Preferences, Development, New application, with `write:statuses` and `write:media`. Signing in with OAuth instead of a token isn't here yet.

A retry reuses the same `Idempotency-Key`, which Mastodon honours for an hour. After 45 minutes without a known outcome the send stops for a person to check, so a slow failure can't post twice.

```sh
bun test
```
