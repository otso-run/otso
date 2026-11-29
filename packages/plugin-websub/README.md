# @otso/plugin-websub

Tells a [WebSub](https://www.w3.org/TR/websub/) hub when your feeds change, so subscribed readers get new posts at once.

```ts
websub({ hub: 'https://hub.example.com/', feeds: ['/feed.xml', '/feed.json'] })
```

Your feeds must name the same hub with `rel="hub"`. The plugin reads the feeds from the live site every `everyMinutes` (5 by default) and pings only when one changed. It runs only when the platform's mode is `production`.

```sh
bun test
```
