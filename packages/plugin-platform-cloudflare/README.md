# @otso/plugin-platform-cloudflare

Runs Otso's plugins on Cloudflare Workers: R2 buckets hold what plugins store, Cloudflare Images shrinks photos that are too large for a network, and a cron trigger runs each plugin's tasks.

```ts
import { cloudflarePlatform, cloudflareWorker } from '@otso/plugin-platform-cloudflare';
import micropub from '@otso/plugin-micropub';

export default cloudflareWorker(env => ({
  me: env.SITE,                       // such as https://example.com/
  timeZone: env.TIME_ZONE,
  platform: cloudflarePlatform({ bucket: env.OTSO, images: env.IMAGES, mode: env.OTSO_MODE }),
  plugins: [micropub(), /* stores, auth, delivery... */],
}), {
  fallback: (request, env) => env.ASSETS.fetch(request),   // the rest of your site
});
```

In `wrangler.jsonc`, bind one R2 bucket, add a cron trigger, and set the mode only on the production Worker:

```jsonc
{
  "r2_buckets": [{ "binding": "OTSO", "bucket_name": "my-site-otso" }],
  "triggers": { "crons": ["*/5 * * * *"] },
  "vars": { "SITE": "https://example.com/", "OTSO_MODE": "production" }
}
```

- **Stores.** Each store a plugin asks for (`state`, `outbox`, `media`) is a folder in the one bucket. Give a store a bucket of its own with `buckets: { media: env.MEDIA }`, for example to serve uploads from a public bucket.
- **Mode.** Only `mode: 'production'` lets plugins send posts, Webmentions and pings. Leave it out on preview deployments and nothing is sent from them.
- **Tokens** are Worker secrets, passed to plugins as settings: `mastodon({ token: env.MASTODON_TOKEN })`.
- **In an existing app** (SvelteKit, Astro, Hono), skip `cloudflareWorker` and call `createKit` with `cloudflarePlatform(...)` yourself, then `kit.fetch(request)` in your request hook and `kit.scheduled()` in your cron handler.

`r2BlobStore(bucket, prefix?)` and `cloudflareImages(binding)` are exported for use on their own.

## Tests

The blob store runs the shared contract from `@otso/testkit` against Miniflare, which is Cloudflare's own R2 implementation running locally.

```sh
bun test
```

It has not been deployed to a live Worker from this repository yet.
