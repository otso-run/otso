# @otso/plugin-syndicate-bluesky

Sends posts to one Bluesky account: text with a link back, links and mentions as facets, up to four photos with alt text, and threads as a reply chain. Needs `@otso/plugin-delivery`.

```ts
blueskySyndicator({ identifier: 'you.example.com', password: '...' })
```

`password` is an app password from Settings, Privacy and security, App passwords, never the account password. Set `service` when the account lives on another AT Protocol server. Signing in with OAuth instead of an app password isn't here yet.

Each post is written under a record key worked out from the post itself, so a retry rewrites the same record. Photos over Bluesky's 1 MB limit are shrunk when the platform has an image resizer, and refused otherwise.

```sh
bun test
```
