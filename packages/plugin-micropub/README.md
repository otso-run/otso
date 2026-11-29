# @otso/plugin-micropub

A [Micropub](https://micropub.spec.indieweb.org/) endpoint and media endpoint as an Otso plugin.

- Create, update, delete and undelete posts, from JSON, form and multipart requests.
- `q=config`, `q=source`, `q=syndicate-to`, `q=channels`, and a post list with paging and filters.
- Uploads (photo, video, audio, up to 25 MiB) go to the `media` blob store and are served from `/media/`, or from `mediaBaseUrl` when another origin serves the store.
- [Syndication threads](../../specs/protocols/micropub-syndication-threads.md) are stored on the post and advertised in `q=config` when a syndicator is installed.

It needs three other plugins, found through slots: an auth plugin (who may post), a content store (where posts go) and a preset (how a post becomes a file). Without auth or a store it answers 503.

| Setting | Default | |
| --- | --- | --- |
| `path` | `/micropub` | The endpoint. The media endpoint is `<path>/media`. |
| `media` | `true` | Accept uploads. |
| `mediaPath` | `/media/` | Where uploads are served on the site. |
| `mediaPrefix` | `publishing/` | Key prefix inside the media store. |
| `mediaBaseUrl` | | A public origin serving the media store directly. |

A create answers `202` with the post's address: the file is saved, and the site's own build publishes it. After each save the plugin emits `post.saved`.

With `@otso/plugin-mcp` in the same kit, the endpoint is also offered to AI clients as five tools (config, list, read, create, update). Each call is a Micropub request with the caller's own token.

```sh
bun test
```
