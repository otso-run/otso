# @otso/plugin-chat

An assistant for your site. An app you approve posts a conversation to your site; the plugin sends it to a model you choose, lets the model use the tools your other plugins offer, and streams the answer back. The provider's key stays on the server.

```ts
chat({
  baseUrl: 'https://models.example.net/v1',   // any OpenAI-compatible API
  apiKey: process.env.CHAT_API_KEY,
  model: 'small-model',
  system: 'Keep answers short. New posts are drafts unless I say publish.',
  monthlyBudget: 5, inputPrice: 0.5, outputPrice: 2   // optional cap, prices per million tokens
})
```

It works with any provider that speaks the OpenAI chat completions API with streaming, which most model hosts and gateways do. Set `reasoningEffort` for providers that take `reasoning_effort`.

## Asking

```sh
curl -N https://example.com/api/chat \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Draft a note about the garden."}]}'
```

- The caller signs in the way any app does: it needs an access token for your site, checked by your auth plugin. Any live token may chat; each tool still checks what the token may do.
- `messages` is the whole conversation so far, turns of `user` and `assistant` text ending with a `user` turn. The plugin keeps no conversations, so the app does.
- The answer is server-sent events: `text` as words arrive, `tool` when a tool starts and ends (its name and `running`, `done` or `error`, never its result), then `done` with the full text, token counts and, with prices set, the cost. A failure ends with `error` instead. Send `Accept: application/json` to get one JSON document at the end.
- `GET /api/chat` with the same token says whether chat is set up, the model, the tools on offer and the month's spend.

## Tools

The assistant is offered every tool your plugins provide through the `mcp-tools` slot, the same ones `@otso/plugin-mcp` serves. With `@otso/plugin-micropub` that is listing, reading, drafting and editing posts, run with the caller's own token. A tool that fails is the model's to act on. An answer may use tools for `maxSteps` rounds (8 unless you change it); the last round is sent without tools so it ends in words. Set `tools: false` for an assistant that only talks.

## Budget

With `monthlyBudget`, `inputPrice` and `outputPrice` set, each answer's tokens are priced and added to the month (UTC), kept in the plugin's state. Once the budget is spent the endpoint answers 429 until next month. An answer that starts under the cap may run a little over it.

## What it does not do

It has no chat page: it is an endpoint for an app or a page of yours to call. It keeps no threads, does not name them, and has no sign-in for visitors, so it is for you, not your readers.

```sh
bun test
```
