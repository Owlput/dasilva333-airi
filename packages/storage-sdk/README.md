# `@proj-airi/storage-sdk`

The storage contract in [RFC 0010](../../docs/rfcs/0010-storage-sdk.md): namespaced handles, atomic conditional change sets, revisions and tombstones, snapshots, committed-change cursors, backend moves, and protected namespaces. The SDK does not choose a medium; hosts bind registered backends.

```ts
import { createStorageHost } from '@proj-airi/storage-sdk'

const host = createStorageHost({
  backends: { local: someBackend }
})
const { id } = await host.createNamespace({ backend: 'local', retention: 100 })

const read = host.issueHandle(id, ['read'])
const change = host.issueHandle(id, ['change'])
const observe = host.issueHandle(id, ['observe'])

const snapshot = await read.snapshot()
await change.commit({
  conditions: [
    { key: 'settings', absent: true }
  ],
  puts: [
    {
      key: 'settings',
      value: new TextEncoder().encode('{}')
    }
  ],
})

if (snapshot.outcome === 'ok') {
  const changes = await observe.readChanges(snapshot.cursor)
  // changes.records carries names and revisions, never values.
}
```

Values are opaque `Uint8Array` bytes and are copied in and out. Read, change and observe are distinct uses. Every operation returns an outcome (`found`, `not-found`, `committed`, `no-change`, `condition-failed`, `too-large`, `capacity-exceeded`, `denied`, `unavailable`, `corrupt`, `unknown`, `history-unavailable`) instead of collapsing failures into an empty result.

Hosts own namespace lifecycle: `createNamespace`, `openNamespace`, `issueHandle`, `revokeHandle`, `unlock`, `lock`, `changeKey`, `promoteNamespace`, `moveNamespace` and `destroyNamespace`. A secure namespace protects key names, values and change records with Web Crypto before a backend sees them. Its key stays behind host operations; handles never supply it.

The `./testing` export is a non-durable memory backend for contract tests. Durable implementations live in `@proj-airi/storage-adapter-indexeddb` and `@proj-airi/storage-adapter-filesystem`; both consume the exported `StorageBackend` contract and the shared commit/clear reducer.

Run the suite with `pnpm -F @proj-airi/storage-sdk test`.
