# @otso/plugin-mentions

Keeps a copy of what other people said about your posts, and serves it to your pages:

- **Webmentions** received for your site by [webmention.io](https://webmention.io).
- **Replies, likes and reposts** on your own Mastodon and Bluesky copies of a post, read straight from those networks.

```ts
mentions({
  webmentionIoToken: process.env.WEBMENTION_IO_TOKEN,
  mastodonProfile: 'https://mastodon.example/@you',
  blueskyHandle: 'you.example.com',
})
```

Every setting is optional. Without a webmention.io token, Webmentions are read live for each page and nothing is kept. Without a Mastodon profile or Bluesky handle, that network is not read.

## Reading mentions from a page

- `GET /api/webmentions?target=/2025/09/29/slug/` returns that post's mentions. Repeat `target` for a post's old addresses.
- `GET /api/webmentions?counts` returns how many likes, reposts and replies each post has.

Markup in replies is cleaned before it is stored and again before it is served: text and links stay, nothing that runs.

## Hiding mentions

With an auth plugin installed, a request with an access token that has the `update` scope is the owner's. The owner's `GET` also returns hidden mentions, marked `hidden`, and the owner can change what is hidden:

```sh
curl -X POST https://example.com/api/webmentions -H "Authorization: Bearer $TOKEN" \
  -H "content-type: application/json" -d '{"action":"hide","id":123}'
```

Actions are `hide` and `show` with an `id`, and `block` and `unblock` with an `author`. Visitors never receive hidden mentions, and counts leave them out.

## Which posts have social copies

To read replies from Mastodon and Bluesky, the plugin needs to know where each post was copied to. Your site serves a small JSON file (at `/backfeed.json` unless you change `targetsPath`):

```json
{ "posts": [{ "path": "/2025/09/29/slug/", "published": "2025-09-29T15:00:00Z", "syndication": ["https://mastodon.example/@you/1"] }] }
```

New posts are read often and old posts rarely. Only copies on the accounts you named are read.

```sh
bun test
```
