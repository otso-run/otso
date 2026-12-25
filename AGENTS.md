# Repository Guidelines

## Project Structure & Module Organization
- `packages/otso.run`: Astro/Starlight docs site. Author guides in `src/content/docs`, reusable layouts in `src/pages`, shared styles in `src/styles`, and static assets in `public`.
- `packages/otso-ios`: the Otso app for iPhone and iPad (SwiftUI, `Otso.xcodeproj`, share extension, `OtsoUITests`) and the `OtsoKit` Swift package with its tests. The Xcode project is generated: run `python3 scripts/generate_project.py` there after adding or moving source files.
- `packages/otso-android`: the Otso app for Android (Kotlin and Compose), with the Micropub and IndieAuth code in the `core` module.
- `packages/otso-lightphone`: Otso Drafts for the Light Phone III (Kotlin, Light SDK): writes and edits drafts, synced live through `packages/otso-drafts-hub`. `./build.sh` there checks out the Light SDK, runs the tests and builds the sideload APK; CI runs it (`.github/workflows/lightphone.yml`).
- `packages/otso-obsidian`: the Otso plugin for Obsidian (TypeScript): drafts as notes, synced through `packages/otso-drafts-hub`, published with Micropub. `bun test` and `bun build.ts` there; CI runs both (`.github/workflows/plugins.yml`).
- `packages/otso-cli`, `packages/otso-indexer`, `packages/otso-search`: the CLI and its connectors, the Rust indexer, and the search server and API.
- `packages/otso-core`, `packages/otso-testkit`, `packages/plugin-*`: the plugin host (`@otso/core`), contract tests for plugin authors, and the first-party plugins (Micropub, stores, presets, IndieAuth, delivery, syndicators, mentions, the social importer, and the Cloudflare platform). The manifest contract is `specs/protocols/plugin-manifest.md`. Run `bun test` and `npx tsc --noEmit` in a package; CI runs both (`.github/workflows/plugins.yml`).
- `ai/` captures agent playbooks; `specs/` holds product briefs and research. Workspace-wide settings live at the root (`pnpm-workspace.yaml`, `vercel.json`, `commitlint.config.cjs`).

## Build, Test, and Development Commands
- `pnpm install`: sync workspace dependencies after cloning or pulling.
- `pnpm dev`, `pnpm build`, `pnpm preview`: run, build, and serve the docs via `pnpm --filter otso.run ...`.
- `pnpm --filter otso.run astro check`: quick content lint to catch broken imports and metadata.
- `xcodebuild -project packages/otso-ios/Otso.xcodeproj -scheme Otso -destination 'generic/platform=iOS Simulator' build`: command-line build for the iOS app; open the same project in Xcode for UI work. It needs a Mac.
- `./gradlew :core:test :app:assembleDebug` in `packages/otso-android`: Android tests and a debug build. CI runs the same command (`.github/workflows/android.yml`).

## Coding Style & Naming Conventions
- Follow Prettier defaults: two-space indentation, kebab-case route folders, PascalCase component exports, and lowercase frontmatter keys.
- Prefer `.mdx` when embedding interactive components; reserve `.astro` for layouts or wrappers.
- Swift code should mirror Apple guidelines—camelCase members, UpperCamelCase types, and focused SwiftUI views grouped by feature inside the matching module.
- Name assets descriptively (`otso-*.png`) and add short comments only when behavior diverges from a standard pattern.

## Testing Guidelines
- Docs: `pnpm --filter otso.run astro check` before committing, then `pnpm --filter otso.run build` prior to pushing to ensure the static build passes.
- iOS: `swift test --package-path packages/otso-ios/OtsoKit` runs the unit tests. UI tests run on the `Otso` scheme against `python3 packages/otso-ios/scripts/fixture_server.py` (see `packages/otso-ios/README.md`). New files should end with `Tests.swift` and keep fixtures in their target folders.
- Android: `./gradlew :core:test` in `packages/otso-android`.
- Plugins: `bun test` in the package. A new store passes `contentStoreContract`, a new platform passes `blobStoreContract`, and every plugin passes `manifestContract`, all from `@otso/testkit`. Fixtures use `example.com` and made-up accounts.
- The apps never ship a personal domain, handle or client ID: test fixtures use `example.com`. The only built-in defaults are Otso's own public IDs (the `www.otso.run/app/` IndieAuth page and the otso-run GitHub OAuth app's client ID); anything else, including a fork's own IDs, goes in `Config/Signing.local.xcconfig` or Gradle properties.

## Commit & Pull Request Guidelines
- Stick to Conventional Commits (`feat: ...`, `refactor: ...`, `feat(ios): ...`) as seen in the git log; write subjects in the imperative tense.
- PRs should outline the change, reference specs or issues, and list manual verification. Include screenshots or clips for UI differences and mention any new commands or environment variables.

## Changelog
- Every PR that changes behavior, commands, configuration or docs adds an entry to `CHANGELOG.md` under `## [Unreleased]`, in the same PR. Skip it only for changes nobody would notice (typo fixes, test-only or CI-only changes).
- Follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): file each entry under `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed` or `Security`, creating the heading if it isn't there yet, in that order.
- Write each entry as one or a few plain sentences about what someone using Otso will notice, not how the code changed. Name the command, flag or source, and give real numbers when they help. End the entry with a link to the PR, e.g. `[#36](https://github.com/otso-run/otso/pull/36)`; open the PR first if you need its number, then add the entry.
- The apps have release notes too, shown inside the app once after an update: `packages/otso-ios/Otso/ReleaseNotes.md`, `packages/otso-android/app/src/main/assets/release-notes.md`, `packages/otso-lightphone/tool/src/main/resources/release-notes.md` and `packages/otso-remarkable/release-notes.md`. A PR that changes what people notice in an app adds a new version at the top of that app's file, with a short plain line for each change. The newest version there is the app's version (on iOS, regenerate the project; on the Light Phone, raise `versionName` and `versionCode` in `lighttool.toml` too). If another PR took the number first, use the next one: someone who skips versions sees the notes for all of them.
- Keep personal data out: no usernames, hostnames, home-folder or share paths, account names, or counts from someone's own archive. Say "a second Mac" or "a network share", not the actual machine or volume.
- When a release is cut, rename `[Unreleased]` to `[x.y.z] - YYYY-MM-DD`, start a fresh empty `[Unreleased]`, and update the compare links at the bottom of the file.

## Configuration & Deployment Notes
- Vercel reads `vercel.json`; run `pnpm build` locally before requesting a deploy. Keep secrets out of the repo (local `.env`, Xcode build settings) and update `ai/` prompts whenever workflows change so other agents can reproduce them.
