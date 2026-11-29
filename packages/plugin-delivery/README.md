# @otso/plugin-delivery

What follows from a post becoming public: Webmentions to every page it links or responds to, and a copy on each network it asked for. Work is kept in a durable queue in the `state` blob store, so nothing is lost on a crash and nothing is sent twice.

1. When Micropub saves a post, the plugin records what should happen (it takes the `publication-queue` slot).
2. On a schedule it reads the site's `/publishing.json`, so posts changed any other way (a direct commit, an import) are picked up too. The first read sends nothing for old posts.
3. Before sending, it waits until the site really serves the post. Removals wait for a 404 or 410.
4. It sends Webmentions, then calls the installed syndicator plugins, saving progress after every step. The copies' links are saved on the post as `syndication`.

Outbound work runs only when the platform's mode is `production`.

## What your site provides

- **The revision on each post page.** `publicationRevision(post)` gives a hash of what readers see. Print it as `<meta name="publishing-revision" content="...">`. If your templates can't, set `publicCheck: 'reachable'` and delivery only waits for the page to answer 200.
- **A manifest**, optional but recommended: write `createPublicationManifest(posts, origin)` to `/publishing.json` in your build. Set `manifestPath: ''` if you have none.

| Setting | Default | |
| --- | --- | --- |
| `publicCheck` | `revision` | `revision` or `reachable`. |
| `manifestPath` | `/publishing.json` | Empty to skip. |
| `everyMinutes` | `1` | How often the queue is worked. |

Every outbound request refuses private and reserved addresses. Host names are resolved over HTTPS at `cloudflare-dns.com` to check that.

```sh
bun test
```
