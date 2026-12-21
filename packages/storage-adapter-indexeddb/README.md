# `@proj-airi/storage-adapter-indexeddb`

A durable browser backend for `@proj-airi/storage-sdk`, built directly on IndexedDB.

```ts
import { createIndexedDbBackend } from '@proj-airi/storage-adapter-indexeddb'
import { createStorageHost } from '@proj-airi/storage-sdk'

const backend = createIndexedDbBackend({ databaseName: 'my-app-storage' })
const host = createStorageHost({
  backends: { local: backend }
})
```

Each namespace is one record in the `namespaces` object store of the database (default `airi-storage-sdk`). Every commit, clear and whole-state replacement runs in one read-write IndexedDB transaction, so its records, sequence and change history become durable together. Options: `databaseName`, an injected `indexedDB` factory, `maxRecordBytes`, `maxChangeSetBytes`, `capacityBytes` and `available`. Capacity counts current record value bytes.

`pnpm -F @proj-airi/storage-adapter-indexeddb test` runs two Vitest projects: Node suites over `fake-indexeddb`, and a Playwright Chromium suite that drives the real IndexedDB and Web Crypto APIs through the SDK. The browser suite covers commits, snapshots, observation, close/reopen cursor resume, secure protection and rekey, and a move between two real databases.
