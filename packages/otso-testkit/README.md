# @otso/testkit

Contract tests for Otso plugins. Pass your test runner (`bun:test`, or anything with `describe`, `test` and `expect`):

```ts
import * as runner from 'bun:test';
import { blobStoreContract, contentStoreContract, manifestContract } from '@otso/testkit';

manifestContract(runner, myPlugin);                              // every plugin
contentStoreContract(runner, 'mine', async () => createMyStore()); // a store
blobStoreContract(runner, 'mine', async () => createMyBlobs());    // a platform's blob store
```

`fakeAuth(me, scope)` is an auth provider for tests that accepts the bearer token `client` and grants the scopes you give it.
