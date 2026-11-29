# @otso/plugin-store-github

Keeps posts as files in a GitHub repository, one commit per change. Writes name the branch head they expect, so two writers never overwrite each other.

`githubStore({ owner, repo, branch, token })` is the published content store. `githubDraftsStore({...})` is a second, private repository for drafts. The token needs read and write access to the repository's contents and nothing else.

```sh
bun test
```
