# @otso/plugin-archive

Your Otso archive as tools for AI clients over [MCP](https://modelcontextprotocol.io/). Claude, an editor or a script you give a token can search what you browsed, wrote, saved, listened to and sent.

| Tool | What it does | Scope |
| --- | --- | --- |
| `otso_search` | Full-text search, filtered by source and month, by best match or date | `read` |
| `otso_get_document` | One entry in full: text, link, date and source details | `read` |
| `otso_day` | Everything from one day, in order, with a count per source | `read` |
| `otso_on_this_day` | The same day in earlier years | `read` |
| `otso_timeline` | Entries per year or month, for everything or a query | `read` |
| `otso_sources` | Every source, its size, dates and last sync | `read` |
| `otso_capture` | Saves a note or a link into the `capture` source | `capture` |

Every tool is one request to the [Otso API](../../specs/protocols/otso-api-v1.md) with the caller's token, so the server checks scopes as it does for the apps. Answers are short text for the model, with the API's JSON as structured content. Dates and "today" are in the host's time zone unless you pass `timeZone`.

## Where it runs

- **Otso Search** serves the tools at `/mcp` (Streamable HTTP, JSON answers, no session). Send a token from `otso pair` or `otso tokens` as `Authorization: Bearer <token>`.
- **Any host** can serve them: `archiveTools(call)` takes a function that sends one API request and returns MCP tools.

```ts
import { archiveTools } from '@otso/plugin-archive';
const tools = archiveTools((path, init) => fetch(`https://my-mac.example.ts.net:5180/api/v1${path}`, { ...init, headers: { authorization: `Bearer ${token}` } }));
```

- **On a site**, as a plugin beside `@otso/plugin-mcp`, which then offers these tools with the rest:

```ts
archive({ server: 'https://my-mac.example.ts.net:5180', token: env.OTSO_TOKEN })
```

The plugin uses its own token, not the caller's, so anyone the MCP plugin lets in can search the archive. The server must be reachable from where the site runs, which a tailnet address is not from a serverless host.

## Tests

```sh
bun test
```
