# @otso/drafts-hub

Live sync of the Otso apps' drafts through Cloudflare. Each draft is an [Automerge](https://automerge.org) document held by its own Durable Object, so two devices can type into the same draft at once (voice typing on a phone while typing on a reMarkable, say) and every keystroke merges. Automerge keeps every change, so any earlier version can be shown or restored, and the hub also commits the draft's Markdown to a GitHub repository after each pause in editing, as a readable history and backup.

The apps sign in to the hub with the token they already use for Micropub. The hub checks it at the site's IndieAuth token introspection endpoint, so there is no GitHub sign-in on the devices any more.

## API

Every request carries `Authorization: Bearer <token>`, and the token needs the `create` scope (change it with `SCOPE`).

| Request | What it does |
| --- | --- |
| `GET /v1/drafts` | Every draft: id, type, title, modified time, deleted, and Automerge heads. `?since=<ms>` for recent ones only. |
| `GET /v1/drafts/events` | WebSocket. `{"type":"changed","draft":{...}}` whenever any draft changes; send `ping` for `pong`. |
| `GET /v1/drafts/:id` | The draft as Markdown, or its Automerge document with `Accept: application/octet-stream`. |
| `POST /v1/drafts/:id` | Automerge changes or a whole saved document, from a device that isn't connected live. Answers with the merged document. |
| `DELETE /v1/drafts/:id` | Marks the draft deleted on every device. Its history stays. |
| `GET /v1/drafts/:id/sync` | WebSocket for live editing. Binary frames both ways are Automerge sync messages (`generateSyncMessage` and `receiveSyncMessage`, in every Automerge binding). |
| `GET /v1/drafts/:id/history` | Every change: hash, actor (one per device), time and message. `?at=<hash>` returns the draft as Markdown at that change. |

A WebSocket from a browser, which can't set headers, can carry the token as a subprotocol instead: offer `otso-drafts` and `otso.bearer.<token in base64url>` (`bearerProtocol` in `@otso/drafts-hub/protocol` builds it), and the hub answers with `otso-drafts`.

Draft ids are the apps' UUIDs. The document's fields are `id`, `type`, `title`, `body` (collaborative text), `meta` (every other front matter key: `tags`, `slug`, `fields`, `legs`, `attachments` and so on), `created`, `modified` and `deleted`. A device creates a new draft's fields in its own first change; the hub never writes them, so there are no competing first versions.

Snapshots use the apps' file format and names (`<title-slug>-<first 8 of id>.md` in the folder), so a repository the apps synced directly keeps working. A snapshot is committed once edits pause for `SNAPSHOT_AFTER` seconds (60 by default), and at least every ten minutes during long sessions. Renaming a draft moves its file in one commit. Attachments are not synced by the hub yet.

## Deploy

```ts
// worker.ts
export { DraftRoomObject, DraftIndexObject } from '@otso/drafts-hub';
import { draftsHub } from '@otso/drafts-hub';
export default draftsHub();
```

Copy `wrangler.example.jsonc` to `wrangler.jsonc`, fill in your site and repository, then:

```sh
wrangler secret put GITHUB_TOKEN   # fine-grained, Contents read and write on the drafts repository only
wrangler deploy
```

Leave `GITHUB_REPOSITORY` or `GITHUB_TOKEN` out to run without snapshots.

Keep `global_fetch_strictly_public` in `compatibility_flags` if the hub shares a zone with your site (say `drafts.example.com` beside `example.com`): without it the hub can't reach the site's introspection endpoint when the site's own Worker calls the hub, and those requests get a 503.

## Tests

```sh
bun test
```

`test/workerd.test.ts` bundles the Worker and runs it in workerd through Miniflare: real Durable Objects with SQLite storage, a real WebSocket, and Automerge's wasm build for Workers.
