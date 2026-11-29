# @otso/plugin-auth-introspection

Checks access tokens with an IndieAuth server you already run, through its token introspection endpoint: `introspectionAuth({ endpoint: 'https://auth.example.com/introspect', token })`. A token must be active, belong to the site's `me`, and carry the scope the request needs. `token` is the credential the endpoint asks resource servers for, if it asks for one.

```sh
bun test
```
