# Apps and plugins

Status: agreed 2026-11-29. The mobile apps are imported. The plugin core and the publishing plugins (Micropub, media, stores, the Markdown preset, token auth, delivery, Mastodon, Bluesky, WebSub) are in `packages/`; the table below says what is built.

## Summary

The Otso apps for iPhone, iPad and Android come from Quill Native, a native Micropub client based on the features of Aaron Parecki's [Quill](https://github.com/aaronpk/Quill). They live in this monorepo as `packages/otso-ios` and `packages/otso-android`.

Otso has one plugin model across the CLI, servers and apps. The stable part is a set of contracts, not one codebase: every piece talks over a documented protocol, and a plugin is anything that implements one. Quill shows why: the server advertises what it can do (`q=config`), so a client needs no plugin. IndieKit shows the other half: a small, fixed set of plugin kinds.

## Three contracts

1. **Micropub and IndieAuth, plus extensions.** The publishing contract between the apps and a website. Extensions live in [`specs/protocols/`](../protocols/), starting with [syndication threads](../protocols/micropub-syndication-threads.md). A plugin that adds an extension ships its proposal.
2. **The Otso API.** HTTP and JSON between the apps and an Otso server: search, timeline, document, coverage, archived sources, and later sync status and settings. Today it is the unversioned `/api/*` of `otso-search`. It becomes `/api/v1/*` with a written schema, advertised with `<link rel="otso">` or `/.well-known/otso`.
3. **The plugin manifest.** One JSON shape for every plugin in any language: `id`, `kind`, `version`, `capabilities` (such as `net:bsky.social`, `secrets:read`, `posts:write`), a `settings` schema, and what it `provides`. The CLI, the servers and the apps read the same manifest to show a plugin's settings.

## Plugin kinds

| Kind | What it does | Runs in | Today |
| --- | --- | --- | --- |
| Source | Pulls one service into its SQLite database | CLI, server | The connectors in `otso-cli/src/connectors` |
| Projection | Turns source rows into events and search documents | indexer | `sources.toml` queries |
| Store | Reads and writes posts or files (GitHub, file system, R2, S3) | server | `plugin-store-github`, `plugin-store-files` |
| Platform | Gives other plugins blobs, state, leases and cron on one host (Cloudflare, Vercel, Netlify, Node) | server | Memory and Node in `otso-core`, Cloudflare Workers in `plugin-platform-cloudflare`; others planned |
| Preset | Maps mf2 JSON to files on disk | server | `plugin-preset-markdown` |
| Endpoint | Serves a protocol over HTTP (Micropub, media, mentions, newsletter signup, MCP, chat) | server | `plugin-micropub`, `plugin-mentions`, `plugin-newsletter-buttondown`, `plugin-mcp`, `plugin-chat`; `plugin-archive` offers MCP tools over the Otso API, served at `/mcp` by `otso-search` and on stdio by `otso mcp` |
| Syndicator | Plans, then sends posts to a network, and reads replies back | server | `plugin-syndicate-mastodon`, `plugin-syndicate-bluesky` send; `plugin-mentions` reads replies, likes and reposts back |
| Importer (PESOS) | Brings silo posts back as site posts | server | `plugin-import-social` (Mastodon and Bluesky posts, likes and reposts); importing from account exports is planned |
| Notifier | Acts on events (Webmention send, WebSub ping) | server | `plugin-delivery`, `plugin-websub` |
| Auth | Issues or checks tokens | server | `plugin-indieauth` issues and checks (passkeys); `plugin-auth-introspection` checks against a server elsewhere |
| App feature | A module built into the apps, switched on when a site or Otso server advertises the matching contract | iOS, Android | Publish (Micropub) |

- **Core, always in this repo:** the three contracts, `@otso/core` (plugin host, events, scheduler, settings and secrets, the mf2 post model), the indexer and search, `OtsoKit` (Swift) and `otso-android/core` (Kotlin), and first-party plugins.
- **Plugins outside the repo:** npm packages that export `definePlugin({...})` with a manifest, loaded by name from the user's config. Contract tests ship as `@otso/testkit`.
- **The apps never load code.** App stores forbid downloaded executable plugins, so app plugins are built-in feature modules, each gated by what the connected site or server advertises.
- **Personal settings are never code.** Domains, handles, time zones, accounts and client IDs live in user config outside the repo.

## App features beyond publishing

The app gets a second, optional connection beside the website: an Otso server (`otso-search`). Pairing uses `otso pair`, which shows a QR code with the server URL and a new token; `otso tokens` lists and revokes them.

| Order | Module | What it does | Server work |
| --- | --- | --- | --- |
| 1 | Search | Search every source, filter by source and date, open a result, keep recent results offline | `/api/v1`, tokens, paging |
| 2 | Timeline and On this day | A day across all sources, with a widget | `timeline` exists |
| 3 | Sources and sync status | Last sync, row counts, coverage gaps, a notification when a source goes stale | Last-sync times |
| 4 | Archive and schedule | Archive a source, choose what each Mac syncs and how often | Read and write sync settings |
| 5 | Run a sync | Start a sync or an index run and watch progress | A job runner with progress |
| 6 | Capture | Share links, quotes, photos and voice notes into an Otso inbox source | A `capture` source |
| 7 | Phone as a source | Health, visits and photo metadata, opted in per type | A `phone` source and background upload |
| Later | Connector setup | Start a source's OAuth sign-in from the phone; secrets stay on the server | Server-side OAuth flows |

## Moving serverless publishing in

An existing personal site already runs Micropub, IndieAuth with passkeys, a Git-backed store, Mastodon and Bluesky syndication with threads, PESOS importers, Webmention and WebSub on Cloudflare Workers. Its pieces move here as `@otso/*` plugins. Site-specific values (domain, accounts, time zone, user agent) become fields in that site's own `otso.config.ts`.

| Phase | Done when |
| --- | --- |
| 0. Seams, in the site | No file outside its Cloudflare module names a storage binding or the site's domain; tests pass unchanged |
| 1. Contracts | Extensions and the manifest schema are in `specs/protocols/`; `@otso/core` exists with a test kit |
| 2. Move | Micropub, media, IndieAuth, store-github, preset-markdown, syndicators, importers, Webmention and WebSub are `packages/plugin-*`, and the site runs on them |
| 3. Second site | A starter deployed by someone else posts from the Otso app and passes IndieWebify |
| 4. Hosts | Vercel, Netlify and Node/Docker platforms pass the same contract tests |

## Earlier notes

[`quill-native-plans/`](quill-native-plans/) holds the syndication text and thread plans written for Quill Native.
