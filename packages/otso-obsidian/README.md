# Otso for Obsidian

An Obsidian plugin that makes a folder of your vault into your Otso drafts: each note is a draft in the apps' Markdown and front matter, synced both ways (live while it's open) through the [drafts hub](../otso-drafts-hub), listed in a Base, and published to your website with Micropub. What it does for someone using it is on [otso.run](https://www.otso.run/reference/apps/obsidian/).

## Build and install

```sh
pnpm install
bun build.ts                         # dist/main.js, manifest.json, styles.css
bun build.ts --vault ~/path/to/vault # also copies them to <vault>/.obsidian/plugins/otso/
bun build.ts --watch --vault …       # rebuilds on change, unminified with a source map
```

Then turn on **Otso** under Settings → Community plugins. It needs Obsidian 1.11.4 or later (for its secret storage, where the token is kept), and works on mobile too: Automerge's WebAssembly is bundled into `main.js`.

## How it fits together

| File | What it does |
| --- | --- |
| `src/note.ts` | Reads a note into the draft's fields, normalised the way the Android writer stores them, and writes a draft as a note (the hub's `toMarkdown`, plus `otso-id`). Notes are compared by what they say, since Obsidian's Properties panel rewrites front matter in its own style. |
| `src/doc.ts` | The draft's Automerge document: `title` and `body` are text, edited with `updateText`; `id`, `type` and meta strings are scalars; one meta key changes at a time. |
| `src/engine.ts` | The sync loop: note edits to the document, documents to the hub (`POST`, merging the answer), remote changes back to notes, deletions both ways, matching files the apps named by their 8-character id, and one live socket for the open note, which also carries where each device's caret is. No Obsidian imports, so it runs in tests. |
| `src/name.ts` | What a draft's note is called, and when Otso may rename it: only names it gave itself (remembered in the plugin's data) or ones that end in the draft's short id, as notes were named before. |
| `src/presence.ts` | Cursors: the hub's presence frames, and turning a caret in the note into a place in the draft's `body` (an Automerge cursor plus its index in code points) and back. |
| `src/cursors.ts` | The CodeMirror extension: other devices' carets as widgets with their names, mapped through edits until new ones arrive, and this device's caret reported when the person moves it. |
| `src/hub.ts` | The hub's HTTP API and sockets. Sockets sign in with the `otso-drafts` + `otso.bearer.<token>` subprotocols, since a browser WebSocket can't send headers. |
| `src/micropub.ts` | IndieAuth (PKCE, `obsidian://otso-auth` redirect, client `https://www.otso.run/app/`) and Micropub, ported from the Android core, plus embedded-picture uploads and Obsidian Markdown clean-up. |
| `src/links.ts` | Matching for what the editor offers: posts after `[[`, people after `@`, tags. The same rules as the Android core's `PostLinks.kt` and `Mentions.kt`. |
| `src/site.ts` | The site's posts and tags and the people followed on Bluesky and Mastodon, read when they get old and kept in `site.json` in the plugin's folder. |
| `src/suggest.ts` | The `[[` and `@` lists and the Tags window. Obsidian asks its own `[[` list first, so `main.ts` moves these ahead of it. |
| `src/base.ts` | The drafts Base. |
| `src/main.ts` | The plugin: settings, commands, vault and editor events, `requestUrl` for HTTP, minimal-diff writes into an open editor. |

Before a remote change is written into a note, the note's current text (the open editor's, not the file on disk) is applied to the document first, so nothing typed is overwritten.

## Tests

```sh
bun test           # note format, documents, the sync engine against the hub's own DraftRoom, Micropub
npx tsc --noEmit
```

`test/workerd.test.ts` runs two vaults against the real hub Worker in workerd through Miniflare, including live editing over WebSockets signed in with the subprotocol.
