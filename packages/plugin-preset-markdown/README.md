# @otso/plugin-preset-markdown

Maps a Microformats post to a Markdown file with YAML front matter and back.

- Files live in a folder per post type (`notes/`, `articles/`, `photos/`, ...) and are named `YYYY-MM-DD-slug.md`.
- Permalinks are `/YYYY/MM/DD/slug/`.
- HTML content is sanitized before it is stored.

`markdownPreset()` tells content stores which paths they may touch. The functions (`createDocument`, `readDocument`, `updateDocument`, `parsePost`, `postPath`, `getPostPermalink`) are exported for a site's own build.

```sh
bun test
```
