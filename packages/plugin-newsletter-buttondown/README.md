# @otso/plugin-newsletter-buttondown

Email signups for a [Buttondown](https://buttondown.com/) newsletter from a form on your own site. The API key stays on the server; a reader's browser only ever talks to your site.

```ts
buttondownNewsletter({ apiKey: process.env.BUTTONDOWN_API_KEY, clientIpHeader: 'cf-connecting-ip' })
```

Point a form at `/api/subscribe` (change it with `path`):

```html
<form method="post" action="/api/subscribe">
  <input type="email" name="email" required>
  <input type="text" name="website" tabindex="-1" autocomplete="off" hidden>
  <button>Subscribe</button>
</form>
```

- Posted as a plain form, it goes back to the page it came from with `?subscribe=subscribed`, `already`, `invalid`, `unavailable` or `failed`. Posted as JSON (`{ "email": "..." }`), it answers with JSON: `{ ok, status, message? }`.
- New subscribers are created unconfirmed, so Buttondown sends a confirmation email first (double opt-in).
- `website` is a field people never see. A signup that fills it is told it worked, and nothing is sent.
- An address Buttondown has unsubscribed or blocked is not signed up again.

`applyNewsletterTheme(apiKey, settings)` and `readNewsletter` are exported for sending your own colours and CSS to Buttondown from a script. The plugin serves no page for that.

It does not send posts. Buttondown's own RSS-to-email feature can email each new post from your site's feed.

```sh
bun test
```
