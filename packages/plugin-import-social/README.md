# @otso/plugin-import-social

Brings what you post on Mastodon and Bluesky back to your own site, as posts in your content store. The IndieWeb calls this [PESOS](https://indieweb.org/PESOS). Likes and reposts come in too, unless you turn them off.

```ts
importSocial({
  mastodonInstance: 'https://mastodon.example',
  mastodonToken: process.env.MASTODON_TOKEN,   // read:statuses, read:favourites, read:accounts; leave out when the Mastodon plugin is connected by signing in
  blueskyHandle: 'you.example.com',            // public records; no password
})
```

It needs a content store plugin and the Markdown preset's layout (`notes/2026-11-06-slug.md`). With a media store, imported photos and link card thumbnails are copied into it; without one they keep pointing at the network.

## What it will and won't import

- **Never twice.** A post is recognized by its address on the network, by the addresses in your posts' `syndication`, and by the id it was imported under (`pesos-source`). That holds even if the importer's own checkpoint is lost.
- **Not what your site sent.** A post your site copied to Mastodon or Bluesky is not imported as a new post, and liking your own post makes no entry. While the delivery plugin is still sending a post, the importer waits.
- **One post for the same words.** The same text posted on both networks within a day becomes one post with both addresses. Short text, photos, replies and anything ambiguous are left as separate posts.
- **Only what is public.** Mastodon posts must be public. A like or boost is kept only of a public post from an account that is not locked. On Bluesky, the liked or reposted post and its author must be visible without signing in.
- **Never sent back out.** Imported posts carry no syndication request, and the delivery plugin skips anything with `pesos-source`.

## How a run goes

Every `everyMinutes` (30 by default) it reads the newest page of each feed, plus one older page while a backfill is under way, and writes at most a dozen posts in one all-or-nothing change against the store revision it read. If something was posted to the site in the meantime, the write is refused and the next run starts over. A long history therefore arrives over many runs.

Posts are stored as Markdown when Markdown shows the same thing, otherwise as HTML. Set `markdownLineBreaks: true` if your site shows a single line break in Markdown as a line break; otherwise posts with line breaks are kept as HTML.

It runs only when the platform's mode is `production`. `processImport(config, { dryRun: true })` reports what a run would import without writing.

## Not here yet

Importing from an account export (a Mastodon archive or a Bluesky repository file), saving videos, and saving a card of the post you replied to, liked or quoted.

```sh
bun test
```

Tested against a file store with stand-ins for both networks, not against the live networks.
