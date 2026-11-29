# @otso/plugin-mcp

An [MCP](https://modelcontextprotocol.io/) server for your own site. An AI client you approve (Claude, an editor, a script) can use the tools your other plugins offer, starting with writing and editing posts.

```ts
mcp({ instructions: 'Posts are Markdown. Create drafts unless asked to publish.' })
```

It serves `/mcp` (change it with `path`) over Streamable HTTP with plain JSON answers and no session, so it runs on a serverless host as it is.

## Tools

The plugin has no tools of its own. Any plugin offers them through the `mcp-tools` slot in `@otso/core`, and they appear here.

`@otso/plugin-micropub` offers five: `micropub_config`, `micropub_list_posts`, `micropub_get_post`, `micropub_create_post` and `micropub_update_post`. Each one is a Micropub request made with the caller's own token, so Micropub checks its scopes exactly as it does for an app. A new post is a draft unless the model is asked to publish.

To add your own:

```ts
kit.provide(MCP_TOOLS, caller => [{
  name: 'say_hello', description: 'Greets the caller.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  call: async () => ({ content: [{ type: 'text', text: `Hello, ${caller.me}` }] }),
}]);
```

A tool that throws answers the model with the error's message, marked as an error. A tool must check for itself what the caller may do.

## Signing in

A client with no token gets a 401 that points at `/.well-known/oauth-protected-resource/mcp`, which names your site's authorization server (RFC 9728). With `@otso/plugin-indieauth` that is your own site: the client sends you to your account page, you sign in with a passkey and choose what it may do. A client that names this endpoint and asks for no scopes is offered the ones in `scopes`.

Any live token for your site may list and call tools; what a tool does is limited by the token's scopes. Set `authorizationServer` when tokens come from somewhere else.

## Not here

Resources, prompts, server-sent events and MCP Apps views that a tool opens. The server code can list resources if you build an `McpServerInfo` yourself with `serveMcp`.

## Tests

```sh
bun test
```

The tests run a whole kit (Micropub, a folder store, a token check) and call it as an MCP client would. It has not been connected to Claude or another real MCP client from this repository.
