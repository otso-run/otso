# Changelog

All notable changes to Otso are recorded here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- When several Macs sync into one shared folder, the Mac that holds the search index can re-index within about a minute of a sync on any of them. Run `otso schedule install-watch` on that Mac and `otso config set index-device <its name>` on the others; their syncs then leave a small change marker on the share instead of building an index of their own. Only one index runs at a time, so the watch, the hourly sync and a manual `otso index` never overlap. Off unless set up. [#68](https://github.com/otso-run/otso/pull/68)
- Running `otso` with no arguments opens one terminal app for everything: Sources (what `otso sync` runs on this Mac, and archiving), Sync now, Import (the guided setup), Status and log, and Settings (index after sync, this Mac's name, where data lives). `otso --help` still lists every command for scripts and schedules. [#63](https://github.com/otso-run/otso/pull/63)
- `otso config sources` opens a panel listing every source with its status, row count, and when and from which Mac it was last synced (or that another Mac is syncing it right now). Tick the sources a bare `otso sync` and the scheduled sync should run on this Mac, archive or unarchive a source, and turn indexing after sync on or off. Choices are saved per Mac in `~/.otso/config/settings.json`, so unticking a shared source on one Mac leaves it to the other. `otso config sources --list`, `--on`, `--off` and `--auto` do the same without the panel. [#61](https://github.com/otso-run/otso/pull/61)
- `otso ingest google-takeout` reads much more of a Google Takeout: Google Chat messages, Google Voice texts, calls and voicemail transcripts, Maps starred places, reviews, saved lists and Timeline visits, Gemini prompts and replies, NotebookLM notebooks, Keep notes, Contacts, Blogger posts and comments, Google Groups messages, every other My Activity product, and Google Photos metadata (titles, descriptions, people, albums and places, never the photos themselves). Each gets its own search source. Unzip all the parts into one folder and pass the folder. [#42](https://github.com/otso-run/otso/pull/42)
- `otso ingest gmail` reads the Mail mbox from a Takeout as its own source. The mailbox is streamed, so a mailbox of tens of GB is fine; subjects, people, message text, attachment names and labels are searchable, spam is left out, and each result opens the message in Gmail. [#42](https://github.com/otso-run/otso/pull/42)
- Readwise Reader documents keep their full article text, and search finds words from the body, not just the title and summary. Results also show the author, site, published date, reading time, tags, notes, reading progress and when you saved and last opened each one. The first sync after upgrading fetches every Reader document once to fill this in. [#38](https://github.com/otso-run/otso/pull/38)
- A Coverage page in Otso Search (`/coverage`) lines up every source on one time axis, so you can see where each archive starts, where it has gaps and which sources have gone quiet. Choose the smallest gap worth flagging, drag to zoom, and open a source's longest gaps or jump to it in search. It works on phones too. [#41](https://github.com/otso-run/otso/pull/41)
- `otso sync devonthink` brings in documents, notes and bookmarks from every open DEVONthink database, with tags, comments and their text, and results link back into DEVONthink. The first run asks once for permission to control DEVONthink. [#53](https://github.com/otso-run/otso/pull/53)
- `otso sync omnifocus` brings in OmniFocus tasks and projects with their notes, project, tags and due dates, read straight from OmniFocus's database so the app doesn't need to be open. Like Things, each task shows up when added and again when completed, and deleted tasks are removed. [#52](https://github.com/otso-run/otso/pull/52)
- `otso sync obsidian` and `otso sync ia-writer` bring in notes from your Obsidian vaults and iA Writer's iCloud library, with front matter titles, dates and tags. Only files that changed are read again, so syncing an unchanged vault takes under a second, and notes you delete are removed. Choose vaults with `obsidianVaults` in `settings.json`; otherwise the vaults Obsidian has open are used. [#51](https://github.com/otso-run/otso/pull/51)
- `otso sync zotero` reads your Zotero library: every item with its authors, abstract, tags and collections, plus the text of your notes and PDF annotations, all searchable. Zotero can stay open while it runs, and items you trash are removed. [#50](https://github.com/otso-run/otso/pull/50)
- `otso sync apple-reminders` brings in Apple Reminders from every account, with notes, list, due date and flag. Like Things, each reminder shows up when it was made and again when it was completed, and reminders deleted in the app are removed. Needs Full Disk Access. [#49](https://github.com/otso-run/otso/pull/49)
- `otso sync google-chrome`, `otso sync arc` and `otso sync dia` read browsing history from Chrome, Arc and Dia, the same way as Helium. Each Mac keeps its own copy, so history from two Macs never mixes. [#48](https://github.com/otso-run/otso/pull/48)
- `otso auth granola` and `otso sync granola` bring in Granola meeting notes through Granola's API: the AI summary, your own notes, attendees, calendar times and the full transcript, all searchable. Later syncs only fetch notes updated since the last run, and notes deleted in Granola are removed. [#47](https://github.com/otso-run/otso/pull/47)
- `otso auth raindrop` and `otso sync raindrop` bring in Raindrop.io bookmarks with their notes, tags, collections and highlights, all searchable. After the first full pull, a sync only reads bookmarks changed since the last one, and bookmarks you trash in Raindrop are removed. [#46](https://github.com/otso-run/otso/pull/46)
- `otso sync apple-calendar` brings in events from every account Calendar.app shows (iCloud, Google, Exchange, subscriptions), which also covers Fantastical. Each sync adds the past occurrences of repeating events that Calendar can still see and keeps the older ones it stored, and removes events you deleted. A second Mac syncing the same calendars adds nothing new. Needs Full Disk Access. [#45](https://github.com/otso-run/otso/pull/45)
- The Coverage page groups sources by the same categories as search, so all browsers or all music services share one lane that only shows a gap when none of them had anything. Select a group to see its sources, or turn grouping off with **by category**. [#43](https://github.com/otso-run/otso/pull/43)
- `otso archive <source>` marks a source you no longer use. Its data stays searchable, but `otso sync` and the scheduled sync skip it, and the Coverage page moves it to an Archived group instead of flagging it as quiet. The Coverage page can archive and unarchive sources too, and `otso unarchive` starts syncing one again. The list is shared by every Mac that syncs into the same sources folder. [#60](https://github.com/otso-run/otso/pull/60)
- `otso log` shows recent sync and index runs, then the sources that are failing or slow, with how long each spent copying, reading and writing and any query slower than a second. Every `otso sync` and `otso index` now records a line in `~/.otso/logs/runs.jsonl` with each source's time, counts and errors, never the data itself. [#39](https://github.com/otso-run/otso/pull/39)
- `otso auth mastodon` and `otso sync mastodon` bring in your Mastodon posts and boosts, plus the posts you favourited and bookmarked, from any instance. Later syncs only fetch what's new, and `otso migrate chronicle` reuses a Chronicle Mastodon token. [#58](https://github.com/otso-run/otso/pull/58)
- `otso sync spotify` keeps your listening history going after the export: it picks up recently played tracks (Spotify keeps only the last 50, so schedule it), keyed so a later export lines up instead of doubling. Sign in with `otso auth spotify`, or bring over a Chronicle setup with `otso migrate chronicle`. [#57](https://github.com/otso-run/otso/pull/57)
- `otso auth foursquare` signs in to Foursquare in your browser, and `otso sync foursquare` keeps Swarm check-ins up to date with venue, address, category and your shout. Check-ins already brought in by the one-time import are replaced, not doubled, and later syncs only fetch new check-ins. [#56](https://github.com/otso-run/otso/pull/56)
- `otso auth notion` and `otso sync notion` keep Notion pages up to date through an integration token, instead of relying on a one-time export. Synced pages replace their exported copies, only pages edited since the last sync are fetched, and pages you trash are removed. [#55](https://github.com/otso-run/otso/pull/55)
- `otso auth todoist` and `otso sync todoist` bring in Todoist tasks, open and completed, with project, labels and due dates. The first sync reaches back to when you joined Todoist; after that only changes are fetched, each completion of a repeating task is kept, and deleted tasks are removed. [#54](https://github.com/otso-run/otso/pull/54)
- `otso sync timing` reads app and document usage from the Timing app's database, so Timing stays current instead of stopping where the Chronicle import ended. It continues an existing Timing archive from its newest entry rather than reading the whole history again, re-reads the last week each run to pick up project changes, and removes entries deleted in Timing. No Full Disk Access needed. [#44](https://github.com/otso-run/otso/pull/44)
- `otso auth bluesky` and `otso sync bluesky` bring in your Bluesky posts and replies, reposts, likes and bookmarks, with the text of the posts you liked or reposted. It signs in with an app password, so scheduled syncs keep working until you revoke it, and later syncs only fetch what's new. [#66](https://github.com/otso-run/otso/pull/66)

### Changed

- Searching in Otso Search no longer stalls on broad queries. A two-letter search that took close to three seconds on a large archive takes about a third of a second, common words are about twice as fast again, and a slow search no longer holds up the timeline, the next search or opening a result. Typing waits for a second character before searching (press Enter to search for a single character, which now matches it as a whole word). Snippets look for the words you typed, so a match found only through a different word form may show the start of the text instead. [#72](https://github.com/otso-run/otso/pull/72)
- `otso index` keeps the search index tidier: it adds indexes that make browsing a source, the timeline and the Coverage page faster, and after a run that changed anything it refreshes query statistics and empties the write-ahead log, which could otherwise sit at hundreds of MB. After a first build or a large import it also merges the full-text index, which can add a minute or more to that run. Rebuild the indexer with `cargo build --release`; the next `otso index` upgrades an existing index in a few seconds. [#72](https://github.com/otso-run/otso/pull/72)
- otso.run is rewritten around what works today: a new homepage covering sources, the Coverage page, several Macs sharing one archive, the terminal app and search, plus new guides for coverage, several Macs, scheduled sync and Google Takeout, and a command reference that matches the CLI. Pages about features that aren't built yet (publishing, plugins, the apps) are grayed out and marked Planned. [#70](https://github.com/otso-run/otso/pull/70)
- Twitter account sources in Otso Search are labelled `Twitter/X · <handle>` for any account, instead of only two built-in ones. Docs and examples no longer use one person's names or paths. [#69](https://github.com/otso-run/otso/pull/69)
- Otso Search is much faster on a large archive. Opening the page, browsing a source or a date range, the timeline and opening a result no longer read the whole index, so they take milliseconds instead of a second or more (and far longer when the disk was busy). Searching a common word is several times faster because results now load 100 at a time as you scroll, and typing waits for a short pause instead of searching on every keystroke. [#67](https://github.com/otso-run/otso/pull/67)
- A bare `otso sync` now includes every local app installed on this Mac, not only ones some Mac had synced before, so a newly installed browser or app isn't silently skipped. Untick any you don't want in `otso config sources`. [#61](https://github.com/otso-run/otso/pull/61)
- `otso sync` runs `otso index` afterwards when at least one source synced, so search stays current without `--index`. Turn it off with `otso config set index-after-sync off` (or in `otso config sources`), or skip it once with `--no-index`. A scheduled sync installed without `--index` now follows this setting too, so on a Mac that doesn't hold the index, turn it off there. [#61](https://github.com/otso-run/otso/pull/61)
- `otso index` picks up edited rows. When a source row changes, or a `sources.toml` query starts selecting more, its search entry is replaced on the next build, so `otso index --fresh` is no longer needed after changing a query. Queries can also return a `metadata` JSON column that shows in the result detail. [#38](https://github.com/otso-run/otso/pull/38)
- `otso index` is several times faster when source databases sit on a network share. A fresh build that took over ten minutes now takes about two, and a routine run with nothing new went from about 50 seconds to about 15. Each source database is copied to `~/.otso/cache/sources` once and reused until it changes, events are written in large batches by one writer at a time, and the search index reads only the events it doesn't have yet. [#39](https://github.com/otso-run/otso/pull/39)
- `otso index` prints a short summary (slowest sources, new search entries, slow queries and failures) instead of a warning for every slow database statement. [#39](https://github.com/otso-run/otso/pull/39)
- `otso auth mastodon` signs you in through the browser: enter your instance, approve read access, and that's it. There's no access token to create or paste. [#65](https://github.com/otso-run/otso/pull/65)

### Fixed

- A bare `otso` no longer freezes when the sources folder is on a network share. The app used to sit on "Reading your sources" for minutes without answering any key, ctrl+c included; it now takes keys right away, opens with the numbers from last time while it reads fresh ones in the background, and `otso status`, `otso config sources` and a bare `otso sync` get through their status check about ten times faster. [#71](https://github.com/otso-run/otso/pull/71)
- In Otso Search, a text search narrowed to a source or a date range showed the count for every match rather than the filtered ones, and kept asking for more results after the last one. [#67](https://github.com/otso-run/otso/pull/67)
- Two Macs, or a manual run alongside the scheduled one, can no longer write the same source at once. Each write takes a `<db>.lock` next to the database on the share, and a second writer skips that source with a note saying which Mac has it, so the next run picks it up. Before, the second copy overwrote the first, and two copies landing together could leave an empty database. Copies to the share also go to a file of their own and are size-checked before they replace the real one. Locks from a run that died are cleared after 6 hours, or immediately when it was this Mac's.
- A scheduled `otso sync` no longer crashes before syncing anything when another Mac replaces a source database on the share while it's being read (`SQLITE_IOERR_VNODE`). That source's row count is left out of the status instead.
- Events from an indexer run that was interrupted part way come back on the next `otso index`. Before, they were dropped from the event store for good. [#38](https://github.com/otso-run/otso/pull/38)
- Reader syncs wait out Readwise's rate limit instead of failing part way through a large pull. [#38](https://github.com/otso-run/otso/pull/38)
- A large source no longer fails a fresh `otso index` with "database is locked" when several sources write at once. [#39](https://github.com/otso-run/otso/pull/39)
- The two mock Twitter accounts used for demo data no longer show up in a real `otso index`; only `otso index --fixtures` builds them. [#39](https://github.com/otso-run/otso/pull/39)
- `otso index` no longer reports a source as failed when its database doesn't have the tables yet, such as a Google Takeout product that wasn't in your export, or when its file is momentarily empty during a sync. Those sources are skipped as not imported yet, and what's already in search for them stays. [#62](https://github.com/otso-run/otso/pull/62)

### Security

- Otso Search no longer renders HTML from result titles and snippets, only its own match highlighting, and only opens http, https, mailto and file links. Text from calendar invites, messages or saved pages can't run scripts in the search page. [#45](https://github.com/otso-run/otso/pull/45)

## [0.2.0] - 2026-11-27

### Added

- `otso-cli`, a command line and terminal UI for getting personal data into Otso. The import flow walks through choosing sources, connecting accounts and running a first sync, with Are.na, Safari and Spotify as the first plugins. [#31](https://github.com/otso-run/otso/pull/31)
- `otso auth`, `otso sync`, `otso ingest`, `otso index`, `otso status` and `otso config`, covering 16 sources in three groups. API sources (Are.na, Readwise, Pinboard, Last.fm, GitHub) save a verified token and sync incrementally. Exports (Spotify, Claude, LinkedIn, Twitter/X, Google Takeout, Pinboard JSON, Last.fm CSV) open the export page, then process the zip or folder and keep a copy. Local macOS apps (Safari, Messages, Notes, Photos, Podcasts, Things) are read from a temporary copy of the app's database. Every write is an upsert on a stable id, so any run can be repeated. [#32](https://github.com/otso-run/otso/pull/32)
- Settings live in `~/.otso/config/settings.json` and apply to every checkout, and personal sources go in `~/.otso/config/sources.local.toml` instead of the repo. Source databases can sit on a network share; the search index should stay on a local disk. [#32](https://github.com/otso-run/otso/pull/32)
- `otso ingest claude` reads the whole claude.ai data export, in both the older single-zip shape and the newer split export. Projects, project knowledge files, memories, published artifacts and docs, design chats, reflections, routines and Claude Code threads each get their own table and search entries, and conversations link back to claude.ai. Login history, app state, file listings, run logs and raw tool transcripts are deliberately left out. [#34](https://github.com/otso-run/otso/pull/34)
- Several Macs can sync into one archive, with one of them doing the indexing. Browser history is stored per device, so search shows which Mac a visit came from. [#35](https://github.com/otso-run/otso/pull/35)
- Helium as a browser history source, through a generic Chromium `History` reader that other Chromium browsers can reuse. [#35](https://github.com/otso-run/otso/pull/35)
- `otso schedule install`, `uninstall` and `status`, which manage a launchd agent that syncs (and optionally indexes) on an interval and logs to `~/Library/Logs/otso/`. [#35](https://github.com/otso-run/otso/pull/35)
- A phone layout for `otso-search`, leaving desktop unchanged. The search field is sized for touch and doesn't trigger zoom on iOS. Category filters scroll as one row of chips, sources and result details open as bottom sheets, result rows take two lines, and the timeline is pinned to the bottom. [#37](https://github.com/otso-run/otso/pull/37)
- `otso-indexer --sources-dir`, so the CLI can point the indexer at a data folder outside the checkout. [#32](https://github.com/otso-run/otso/pull/32)

### Changed

- API tokens are stored in `~/.otso/config` with owner-only permissions, instead of a `data/config/` folder in the working directory. [#31](https://github.com/otso-run/otso/pull/31)
- Upgraded the workspace to pnpm 12.23.0. [#31](https://github.com/otso-run/otso/pull/31)
- Apple Notes and Photos are keyed on their iCloud ids instead of per-Mac ids, so the same note or photo synced from two Macs is stored once. The first sync on each Mac replaces the rows it stored under its old ids. [#35](https://github.com/otso-run/otso/pull/35)
- `otso sync` skips local sources whose app isn't installed and exits cleanly. With no arguments it syncs the local apps that are on this Mac and have been synced before. It stops when the sources folder is on a network share that isn't mounted, rather than creating a local folder in its place. Each source reports how many events are stored and when it was last synced. [#35](https://github.com/otso-run/otso/pull/35)
- Sources with a suffix, like per-device browser history, take their category and display name from the base source in both the indexer and the search UI. [#35](https://github.com/otso-run/otso/pull/35)

### Fixed

- Are.na sync picks up edited blocks, which the unchanged-channel skip used to miss because editing a block doesn't touch its channel. It also picks up your blocks that live in other people's channels. Each sync now reports blocks new and updated. [#33](https://github.com/otso-run/otso/pull/33)
- `otso status` no longer lists sources from `sources.local.toml` twice. [#35](https://github.com/otso-run/otso/pull/35)

### Removed

- Build output (`otso-indexer/target/`, `otso-search/.svelte-kit/`) is no longer tracked. Local data folders are ignored at any depth, so personal databases copied into a package are never committed. [#31](https://github.com/otso-run/otso/pull/31)

## [0.1.0] - 2026-01-10

### Added

- `otso-indexer`, a Rust indexer that extracts events from SQLite sources described in `sources.toml`. It processes sources in parallel, writes in batch transactions that roll back on failure, parses more than 15 timestamp formats, and builds an FTS5 search projection. Ships with 23 sources across 14 categories. [#30](https://github.com/otso-run/otso/pull/30)
- Aggregation for high-volume sources, so millions of records become a manageable set of summaries: `daily` and `hourly` group by time and key fields, and `session` groups events separated by less than a gap threshold (30 minutes by default). [#30](https://github.com/otso-run/otso/pull/30)
- `otso-search`, a SvelteKit search UI with full-text search across every indexed source, a timeline histogram, category, source and date filters, keyboard navigation, and virtual scrolling for long result lists. [#30](https://github.com/otso-run/otso/pull/30)
- Specs for the plugin system, event store, projections and indexer, plus 30 Rust tests and 22 Playwright tests. [#30](https://github.com/otso-run/otso/pull/30)
- Docs: a Run Local Search tutorial for setting up the indexer and search UI, and a `sources.toml` reference. [#30](https://github.com/otso-run/otso/pull/30)
- Docs: Chronicle in the ecosystem page, Omnivore in the inspirations list, and Apple Podcasts, email (IMAP/mbox), iMessage, Safari, shell history and Zulip in the sources table. [#26](https://github.com/otso-run/otso/pull/26) [#28](https://github.com/otso-run/otso/pull/28)
- Vercel Analytics on otso.run. [#25](https://github.com/otso-run/otso/pull/25)

### Changed

- The docs separate what's available now from what's on the roadmap, and the architecture diagrams show the components that actually run. [#30](https://github.com/otso-run/otso/pull/30)
- Homepage cards on otso.run no longer have link underlines, and show a visible focus outline instead. [#27](https://github.com/otso-run/otso/pull/27)

### Fixed

- A localhost URL in the tutorial that broke the Vercel build. [#30](https://github.com/otso-run/otso/pull/30)

[Unreleased]: https://github.com/otso-run/otso/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/otso-run/otso/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/otso-run/otso/releases/tag/v0.1.0
