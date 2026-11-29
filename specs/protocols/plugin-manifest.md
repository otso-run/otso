# The Otso plugin manifest

Status: version 1, implemented in `@otso/core` (`packages/otso-core/src/manifest.ts`). The machine-readable form is [`plugin-manifest.schema.json`](plugin-manifest.schema.json), which is generated from that file and checked by its tests.

Every Otso plugin, in any language, describes itself with one JSON object. The command line, a server and the apps read the same object, so each can list a plugin, show its settings and decide what it is allowed to touch without loading its code.

```json
{
  "id": "syndicate-bluesky",
  "kind": "syndicator",
  "version": "1.0.0",
  "name": "Bluesky",
  "capabilities": ["net:*", "blob:state", "posts:read", "secrets:read"],
  "settings": {
    "identifier": { "type": "string", "title": "Bluesky handle" },
    "password": { "type": "secret", "title": "App password", "optional": true }
  },
  "provides": { "syndicateTo": ["bluesky"] }
}
```

## Fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lowercase letters, digits and hyphens, at most 64 characters. Unique within one host. |
| `kind` | yes | One of the kinds below. |
| `version` | yes | The plugin's semantic version. |
| `name`, `description` | no | Text for a settings screen. |
| `capabilities` | yes | What the plugin may touch. May be empty. |
| `settings` | no | The settings the plugin takes, by camelCase name. |
| `provides` | no | What the plugin adds, by contract. Free-form; the keys in use are listed below. |

Unknown top-level fields are an error, so a misspelled field is reported instead of ignored.

## Kinds

`source`, `projection`, `store`, `platform`, `preset`, `endpoint`, `syndicator`, `importer`, `notifier`, `auth`, `app-feature`. What each does is in [`specs/007-apps-and-plugins/plan.md`](../007-apps-and-plugins/plan.md). `endpoint` is a plugin that serves a protocol over HTTP, such as Micropub or its media endpoint.

## Capabilities

| Capability | Grants |
| --- | --- |
| `net:<host>` | Requests to that host. `net:*.example.com` covers its subdomains. `net:*` covers any host, for plugins whose hosts come from settings or from posts (a Mastodon instance, a Webmention target). |
| `blob:<name>` | The host's blob store with that name, such as `blob:state` or `blob:media`. |
| `posts:read`, `posts:write` | Reading or changing posts in the content store. |
| `media:read`, `media:write` | Reading or adding uploaded media. |
| `secrets:read` | The plugin has `secret` settings. |
| `events:emit`, `events:listen` | Sending or receiving kit events such as `post.created`. |
| `cron` | The plugin registers scheduled tasks. |

A host enforces what it can. `@otso/core` refuses a blob store or a network host the manifest did not declare. The other capabilities are declarations today: they are what a settings screen shows, and what a sandboxed host can enforce later.

## Settings

Each setting has a `type` (`string`, `secret`, `url`, `boolean`, `number` or `string[]`), a `title`, and optionally a `description`, `optional: true` and a `default`. A setting is required unless it is optional or has a default. A `secret` has no default and is never shown back: a host reports only whether it is set.

A host checks the given settings against the manifest before the plugin starts. A missing required setting, a value of the wrong type or a setting the manifest does not list stops the host with a message naming the plugin and the setting.

Settings are where personal values go: a domain, a handle, an instance, a repository, a token. None of them belongs in a plugin's code or in this repository.

## `provides`

| Key | Used by | Value |
| --- | --- | --- |
| `routes` | endpoint, auth | Paths the plugin serves, such as `["/micropub", "/micropub/media"]`. |
| `micropub` | endpoint | Micropub queries and extensions, such as `["q=config", "q=source", "syndication-thread"]`. |
| `slots` | any | Services the plugin leaves for other plugins, such as `["content-store"]`. |
| `syndicateTo` | syndicator | Networks the plugin can send to. |
| `importFrom` | importer | Networks the plugin can import from. |
| `events` | any | Events the plugin emits. |
| `tasks` | any | Scheduled tasks the plugin registers. |

## In TypeScript

```ts
import { definePlugin } from '@otso/core';

export default definePlugin<{ greeting: string }>({
  manifest: {
    id: 'hello', kind: 'endpoint', version: '1.0.0', capabilities: [],
    settings: { greeting: { type: 'string', title: 'Greeting', default: 'hi' } },
    provides: { routes: ['/hello'] }
  },
  setup(kit) {
    kit.route('GET', '/hello', () => new Response(kit.settings.greeting));
  }
});
```

`@otso/testkit` has `manifestContract`, `blobStoreContract` and `contentStoreContract`, so a plugin outside this repository can run the same checks as a built-in one.
