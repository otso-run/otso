# @otso/plugin-store-files

Keeps posts as files in a folder on this machine: `filesStore({ dir: '/srv/site/content' })`. Use it when the site generator reads a local folder, or when something else commits and pushes the folder.

Revisions are Git blob hashes, and a hidden `.otso-head` file changes with every write so stale writers are refused. Writes are serialized inside one process: point only one Otso process at a folder.

```sh
bun test
```
