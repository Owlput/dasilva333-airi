# `@proj-airi/storage-adapter-filesystem`

A durable Node filesystem backend for `@proj-airi/storage-sdk`.

```ts
import { createFilesystemBackend } from '@proj-airi/storage-adapter-filesystem'
import { createStorageHost } from '@proj-airi/storage-sdk'

const backend = createFilesystemBackend({ directory: '/path/to/storage' })
const host = createStorageHost({
  backends: { local: backend }
})
```

The directory holds one JSON file per namespace, named from the base64url namespace id. Writes use a temporary file with a sync and an atomic rename. Every read-modify-write (commit, clear, create, whole-state replacement and delete) holds the namespace's inter-process lock from `proper-lockfile`: an atomically created lockfile with mtime heartbeats, stale detection and ownership-checked release. `lockStaleMs` (at least 5,000, default 60,000) sets the stale threshold and `lockTimeoutMs` bounds waiting. This lock is an adapter-internal mechanism; callers use the SDK's normal operations. Other options are `directory` (required) and limits (`maxRecordBytes`, `maxChangeSetBytes`, `capacityBytes`, `available`). Capacity counts current record value bytes.

The package is Node-only. `pnpm -F @proj-airi/storage-adapter-filesystem test` runs contract tests over a real temporary directory, concurrent writers in separate child processes, and SDK integration tests, including cross-adapter moves between this backend and the IndexedDB adapter under `fake-indexeddb`.
