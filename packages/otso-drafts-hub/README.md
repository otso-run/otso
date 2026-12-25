# @otso/drafts-hub

Live sync of the Otso apps' drafts through Cloudflare. Each draft is an [Automerge](https://automerge.org) document held by its own Durable Object, so two devices can type into the same draft at once (voice typing on a phone while typing on a reMarkable, say) and every keystroke merges. Automerge keeps every change, so any earlier version can be shown or restored, and the hub also commits the draft's Markdown to a GitHub repository after each pause in editing, as a readable history and backup.

The apps sign in to the hub with the token they already use for Micropub. The hub checks it at the site's IndieAuth token introspection endpoint, so there is no GitHub sign-in on the devices any more.

## API

Every request carries `Authorization: Bearer <token>`, and the token needs the `create` scope (change it with `SCOPE`).

| Request | What it does |
| --- | --- |
| `GET /v1/drafts` | Every draft: id, type, title, modified time, deleted, `posted` (when it was posted, if it was), and Automerge heads. `?since=<ms>` for recent ones only. |
| `GET /v1/drafts/events` | WebSocket. `{"type":"changed","draft":{...}}` whenever any draft changes; send `ping` for `pong`. |
| `GET /v1/drafts/:id` | The draft as Markdown, or its Automerge document with `Accept: application/octet-stream`. |
| `POST /v1/drafts/:id` | Automerge changes or a whole saved document, from a device that isn't connected live. Answers with the merged document. |
| `DELETE /v1/drafts/:id` | Marks the draft deleted on every device. Its history stays. Add `?posted` when the draft was posted: see below. |
| `GET /v1/drafts/:id/sync` | WebSocket for live editing. Binary frames both ways are Automerge sync messages (`generateSyncMessage` and `receiveSyncMessage`, in every Automerge binding). |
| `GET /v1/drafts/:id/history` | Every change: hash, actor (one per device), time and message. `?at=<hash>` returns the draft as Markdown at that change. |

A WebSocket from a browser, which can't set headers, can carry the token as a subprotocol instead: offer `otso-drafts` and `otso.bearer.<token in base64url>` (`bearerProtocol` in `@otso/drafts-hub/protocol` builds it), and the hub answers with `otso-drafts`.

Draft ids are the apps' UUIDs. The document's fields are `id`, `type`, `title`, `body` (collaborative text), `meta` (every other front matter key: `tags`, `slug`, `fields`, `legs`, `attachments` and so on), `created`, `modified`, `deleted` and `posted`, and `position` once someone moved the draft in their own order of drafts. `position` is a number of milliseconds and the highest goes first; a draft without one goes where it was made (`created`), and drafts at the same place go by id. Moving a draft writes a `position` between its new neighbors' and nothing else, so it doesn't change `modified`. A device creates a new draft's fields in its own first change; the hub never writes them, so there are no competing first versions.

Snapshots use the apps' file format and names (`<title-slug>-<first 8 of id>.md` in the folder), so a repository the apps synced directly keeps working. A snapshot is committed once edits pause for `SNAPSHOT_AFTER` seconds (60 by default), and at least every ten minutes during long sessions. Renaming a draft moves its file in one commit. Attachments are not synced by the hub yet.

### Posted drafts

A draft another device deleted comes back when a device that still had it changes it, so an accidental delete never loses words. A posted draft must not come back: a device that opened it before it heard of the post would otherwise make it a draft again everywhere. So a device that posts a draft sends `DELETE /v1/drafts/:id?posted` (or, like the Light Phone, sets `posted` to the time in milliseconds along with `deleted` in its own change), and from then on the hub deletes the draft again after any change that brings it back. The late device's words stay in the history. The apps remove a draft whose document is posted, edited or not, and never bring one back.

### Cursors

The live-editing socket also carries text frames, so each device can show where the others are typing. A device sends JSON when its caret moves (the Light Phone waits until it has been still for 250 ms) and again when the socket reconnects:

```json
{"type":"presence","name":"iPhone","cursor":"<Automerge cursor>","index":42}
```

- `name` is shown beside the cursor (60 characters at most).
- `cursor` is an Automerge cursor on the `body` text (`makeCursor` / `toString` in every binding), so it stays on the same character as the text changes. Leave it out at the very end of the text, where there is no character to point at.
- `index` is the caret's position in Unicode code points, used when there is no cursor or the cursor can't be found.

The hub adds `peer` (one per socket) and relays the message to every other device with that draft open, and sends each newcomer the last message of every device already there. When a socket closes it sends `{"type":"presence","peer":"...","gone":true}`. Nothing is stored. Other text frames are ignored, and so are presence frames over 1 KB. A device places a cursor with `lookupCursorIndex`, falling back to `index`, again after every change it receives, and drops everyone's cursors when its socket drops.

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

## Tests

```sh
bun test
```

`test/workerd.test.ts` bundles the Worker and runs it in workerd through Miniflare: real Durable Objects with SQLite storage, a real WebSocket, and Automerge's wasm build for Workers.
