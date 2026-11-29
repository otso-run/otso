# Otso API, version 1

Status: implemented in Otso Search (`packages/otso-search`), 2026-11.

The Otso API is how the Otso apps, and anything else you allow, read your archive from the Mac that runs Otso Search. It is plain HTTP and JSON. Every route except discovery needs a token.

## Discovery

`GET /.well-known/otso` needs no token and answers:

```json
{ "otso": { "api": "https://mac.example.ts.net:5180/api/v1", "versions": [1] } }
```

A client that is given only a server address fetches this first and uses `api` as the base for everything below.

## Tokens and pairing

- `otso pair` on the Mac makes a token and shows a QR code for the link `otso://pair?server=<origin>&token=<token>&name=<name>`. The app reads the link, checks discovery, and keeps the token in the device keychain.
- Tokens look like `otso_` followed by 43 base64url characters. Send one as `Authorization: Bearer <token>`.
- The Mac stores only a SHA-256 hash of each token, in `~/.otso/config/api-tokens.json` (owner-only). `otso tokens` lists them and `otso tokens revoke <id>` removes one; the server notices at the next request.
- Each token has scopes:
  - `read`: every `GET` route.
  - `archive`: archiving and unarchiving sources.
  - `capture`: saving notes and links into the `capture` source.
  - `sync`: starting a sync and changing the sync schedule. Phones paired before it existed need `otso pair` again to get it.
- Use HTTPS beyond the local machine, for example through `tailscale serve`. `otso pair` warns about a plain `http://` address.

## Errors

Errors use the HTTP status and a body like:

```json
{ "error": { "code": "unauthorized", "message": "This token is unknown or was revoked. Pair again with `otso pair`." } }
```

| Status | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` | A parameter is missing or out of range |
| 401 | `unauthorized` | No token, or a token the server doesn't know |
| 403 | `forbidden` | The token lacks the scope |
| 404 | `not_found` | No such entry |
| 409 | `busy` | A sync started from the API is still running |
| 503 | `unavailable` | The search index can't be read |

`message` is written for a person and may change; clients branch on `code`.

## Shared shapes

An **entry** is one item in the archive:

```json
{
  "id": 34054,
  "source": "pinboard",
  "type": "bookmark",
  "title": "Notes on sourdough hydration",
  "snippet": "tags: <mark>sourdough</mark> hydration",
  "date": "2012-01-30T10:38:08.000Z",
  "url": "https://example.org/notes",
  "image": null
}
```

- `id` is stable until the index is rebuilt with `otso index --fresh`.
- `snippet` is HTML-escaped text (`&amp;`, `&lt;`, `&gt;`) in which matched words are wrapped in `<mark>…</mark>`. Those are the only tags.
- `date` is ISO 8601 in UTC, or `null` for an undated entry. `url` is `null` when the entry has no link.
- `image` is the path of the entry's picture on this server, for Apple Photos and Google Photos entries (`/api/v1/photos/googlephotos/gphoto-…`), and `null` for everything else. Fetch it with the same token; see `GET /api/v1/photos/{source}/{id}`.

## Routes

### `GET /api/v1`

What the server offers and what the token may do.

```json
{
  "version": 1,
  "server": "otso-search",
  "features": ["search", "documents", "timeline", "on-this-day", "day", "sources", "archive", "capture", "capture-media", "sync", "schedule", "mcp", "photos"],
  "token": { "id": "cb786f29", "name": "Phone", "scopes": ["read", "archive", "capture", "sync"] }
}
```

Apps show a feature only when it is listed here. New features are added to the list without a new version.

### `GET /api/v1/search`

| Parameter | Default | |
| --- | --- | --- |
| `q` | empty | Words to find; each matches as a prefix. A word with punctuation in it (`example.com`) matches as a phrase, and text in double quotes matches exactly. Empty with a filter lists newest first. |
| `sources` | all | Comma-separated source names |
| `from`, `to` | none | Months, `YYYY-MM`, inclusive |
| `sort` | best match | `relevance`, `newest` or `oldest`. Without `q` the default is `newest`. |
| `limit` | 50 | 1 to 200 |
| `offset` | 0 | From `nextOffset` of the previous page |

```json
{ "query": "sourdough", "results": [/* entries */], "facets": [{ "source": "safari", "count": 409 }], "total": 1820, "nextOffset": 50 }
```

`facets` counts every match per source, ignoring the `sources` filter, so a client can offer the other sources. `nextOffset` is `null` on the last page.

### `GET /api/v1/documents/{id}`

One entry in full: the entry fields without `snippet`, plus `content` (plain text) and `metadata` (source-specific details such as author or tags; `{}` when there are none).

A photo entry also has `alsoIn`: the same photo in the other photo source (the same file name taken at the same second), as `{ "source": "googlephotos", "url": "https://photos.google.com/photo/…", "image": "/api/v1/photos/…" }`, or `null`. An Apple Photos entry has no `url` of its own, so `alsoIn.url` is the way to open it in Google Photos.

### `GET /api/v1/timeline`

Counts per month and source, for `q` and `sources` as in search.

```json
{ "months": [{ "month": "2024-03", "source": "safari", "count": 212 }], "first": "2009-12", "last": "2026-11", "totals": [{ "source": "safari", "count": 4758 }] }
```

`totals` includes undated entries; `months` doesn't.

### `GET /api/v1/on-this-day`

| Parameter | Default | |
| --- | --- | --- |
| `date` | today in UTC | `YYYY-MM-DD`, the phone's own date |
| `tzOffset` | 0 | The phone's offset from UTC in minutes, east positive (New York in winter is `-300`) |
| `limit` | 20 | Entries per year, 1 to 100 |

```json
{ "date": "2026-11-29", "tzOffset": -300, "years": [{ "year": 2011, "count": 2, "entries": [/* entries, earliest first */] }] }
```

Years before `date`'s year that have entries on that day, oldest first. On 29 February, years without one are left out.

### `GET /api/v1/day`

| Parameter | Default | |
| --- | --- | --- |
| `date` | required | `YYYY-MM-DD` |
| `tzOffset` | 0 | The caller's offset from UTC in minutes on that day, east positive |
| `limit` | 200 | Entries to list, 1 to 2000 |

```json
{ "date": "2019-07-04", "tzOffset": -240, "total": 44, "sources": [{ "source": "lastfm", "count": 7 }], "entries": [/* entries, earliest first */] }
```

Everything from one local day, in the order it happened. `total` and `sources` count the whole day, which can be more than `entries` holds.

### `GET /api/v1/sources`

```json
{
  "sources": [{
    "name": "safari",
    "total": 4758,
    "undated": 10,
    "firstDate": "2014-12-03",
    "lastDate": "2024-05-31",
    "archived": false,
    "lastSync": { "at": "2026-11-28T10:00:00Z", "ok": true, "device": "desk-mac" }
  }]
}
```

- Every source in the search index, largest first.
- `lastSync` is the latest `otso sync` or `otso ingest` of that source logged on the Mac that runs the server, or `null`. A per-device source such as `safari-desk-mac` takes the run of `safari`.
- `error` appears in `lastSync` when the run failed.

### `PUT /api/v1/sources/{name}/archived`

Needs the `archive` scope. Body `{ "archived": true }` or `false`. Answers `{ "name": "lastfm", "archived": true }`. It changes the same list as `otso archive`: syncs skip an archived source, and its data stays searchable.

### `POST /api/v1/capture`

Needs the `capture` scope. Saves a note or a link into your archive without publishing it.

```json
{ "id": "6f1c2a9e-8d4b-4c1e-9a57-2f0b3d6e1a44", "text": "Try 75% hydration next time", "url": "https://example.org/notes", "title": "Notes on sourdough hydration", "date": "2026-11-29T04:12:00Z" }
```

- Send `text`, `url`, or both. `title` is optional. A capture with a `url` is a bookmark; one without is a note.
- `id` is optional: letters, digits and dashes, 8 to 64 of them, such as a UUID the app makes when the person taps Save. Saving the same `id` again returns the first capture with `200` and changes nothing, so an app can retry safely. A new capture answers `201`.
- `date` is when it was captured, ISO 8601; it defaults to now.
- `text` is up to 100,000 characters, `title` up to 500, and `url` must be `http` or `https`.

```json
{ "capture": { "id": "6f1c2a9e-8d4b-4c1e-9a57-2f0b3d6e1a44", "source": "capture", "type": "bookmark", "title": "Notes on sourdough hydration", "text": "Try 75% hydration next time", "url": "https://example.org/notes", "date": "2026-11-29T04:12:00.000Z", "media": null } }
```

**Photos and voice notes.** When `features` lists `capture-media`, send `multipart/form-data` instead of JSON: the same fields as form fields, and the photo or recording as a file field named `file`. A photo can be JPEG, PNG, HEIC or WebP, and a recording M4A (`audio/mp4`), AAC, MP3, WebM, Ogg or WAV, up to 50 MB. Text is optional then. The capture's `type` is `photo` or `voice-note`, and `media` describes the file:

```json
{ "capture": { "id": "0b6d1f8a-3c2e-4f7a-9d15-8e4a2c6b7f30", "source": "capture", "type": "voice-note", "title": null, "text": null, "url": null, "date": "2026-11-29T04:15:00.000Z", "media": { "kind": "audio", "contentType": "audio/mp4", "size": 48213, "url": "/api/v1/capture/0b6d1f8a-3c2e-4f7a-9d15-8e4a2c6b7f30/media" } } }
```

Another type answers `415` with code `unsupported_media`, and a bigger file `413` with code `too_large`. The file is kept in `<sources-dir>/capture/media/`, next to the database. A retry with the same `id` keeps the first file.

### `GET /api/v1/capture/{id}/media`

Needs the `read` scope. Answers the photo or recording saved with that capture, with its content type, or `404`.

The server writes the capture to `<sources-dir>/capture/chronicle/chronicle.db` and leaves a change marker, so the Mac that holds the index adds it within about a minute (with `otso schedule install-watch`), or at the next `otso index`. It is not in search results until then.

### `GET /api/v1/photos/{source}/{id}`

Needs the `read` scope. Answers a photo entry's picture as a JPEG; use the entry's `image` path rather than building it. `?size=thumb` (the default) is at most 360 pixels on the long edge, `?size=large` at most 1600. A video answers a still. `404` when the server has no picture for it, for example when the Photos library can't be read or the Takeout zips aren't reachable. Responses can be cached for 30 days.

### `GET /api/v1/sync` and `POST /api/v1/sync`

`POST` needs the `sync` scope and starts `otso sync` on the Mac that runs the server, from the same checkout, exactly as if it were typed there. Body `{}` syncs the sources chosen for that Mac in `otso config sources`; `{ "sources": ["lastfm", "notes"] }` syncs those. It answers `202`, or `409` with code `busy` while a sync started this way is still running. Whether it indexes afterwards follows the Mac's index-after-sync setting.

`GET` needs `read` and returns the latest sync started from the API, or `null` when there hasn't been one since the server started:

```json
{ "sync": { "running": false, "startedAt": "2026-11-29T10:40:00.000Z", "finishedAt": "2026-11-29T10:41:12.000Z", "ok": true, "sources": [], "output": ["✓ notes: 3 new"] } }
```

`output` is the last 40 lines the CLI printed, without colours. Each source's result also shows up in `lastSync` of `GET /api/v1/sources`.

### `GET /api/v1/schedule` and `PUT /api/v1/schedule`

How often the Mac that runs the server syncs on its own, through the launchd agent `otso schedule install` writes. `schedule` is listed in `features` only on macOS.

```json
{ "schedule": { "supported": true, "installed": true, "everyMinutes": 60, "sources": [], "index": null } }
```

`sources` empty means the sources chosen for that Mac; `index` is `true` or `false` when pinned with `--index` or `--no-index`, else `null`. `PUT` needs the `sync` scope. Body `{ "everyMinutes": 30 }` (5 to 1440) runs `otso schedule install --every 30`, keeping the sources and indexing as they were; `{ "everyMinutes": null }` runs `otso schedule uninstall`. It answers with the new schedule, or `500` with code `failed` and the CLI's last line.

## MCP

`/mcp` (outside `/api/v1`) is an [MCP](https://modelcontextprotocol.io/) server over Streamable HTTP, listed in `features` as `mcp`. It takes the same tokens: a client sends `Authorization: Bearer <token>`, and each of its tools is one request to the routes above, made with that token. `otso mcp token` makes a token for an AI client and prints its setup, and `otso mcp` serves the same tools on stdin and stdout for clients that start a command. The `read` scope gives search, documents, a day, on this day, the timeline and sources; `capture` adds a tool that saves a note or a link. The tools are in `packages/plugin-archive`.

## Versioning

Fields and routes are only added within version 1. Removing or changing one means `/api/v2`, listed in discovery's `versions` beside 1 for as long as the apps need it.

Plugins don't add routes under `/api/v1`; they serve their own paths (see the plugin manifest in this folder).
