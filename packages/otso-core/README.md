# @otso/core

The Otso plugin host. It has no framework and no host bindings in it: it runs anywhere `fetch`, `Request`, `Response` and Web Crypto exist.

- **Manifest** (`manifest.ts`): the one JSON shape every plugin declares. The contract is [`specs/protocols/plugin-manifest.md`](../../specs/protocols/plugin-manifest.md).
- **Kit** (`kit.ts`): `createKit({ me, timeZone, platform, plugins })` gives `kit.fetch(request)` and `kit.scheduled(time)`. Plugins register routes, tasks, events and services in `setup`.
- **Platform** (`platform.ts`, `node.ts`): named blob stores with conditional writes. `memoryPlatform()` for tests, `nodePlatform({ dataDir })` from `@otso/core/node` for one process on one machine.
- **Post model** (`mf2.ts`), **content store contract** (`content-store.ts`), the **access-token check** (`auth.ts`), a **public-Internet fetch** that refuses private addresses (`public-fetch.ts`) and the **delivery outbox** (`outbox.ts`).

```sh
bun test        # in this folder
```

Personal values (a domain, a handle, a token) are plugin settings in your own config. They never go in this repository.
