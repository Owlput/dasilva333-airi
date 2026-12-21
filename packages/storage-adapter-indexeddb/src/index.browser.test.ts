import type { SnapshotResult, StorageBackend } from '@proj-airi/storage-sdk'

import { createStorageHost } from '@proj-airi/storage-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { createIndexedDbBackend } from './index'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const cleanups: Array<{ backend: StorageBackend, databaseName: string }> = []

afterEach(async () => {
  const entries = cleanups.splice(0)
  for (const { backend } of entries)
    await backend.close?.()
  for (const databaseName of new Set(entries.map(entry => entry.databaseName))) {
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(databaseName)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    })
  }
})

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function createBackend(databaseName = `airi-storage-browser-${crypto.randomUUID()}`) {
  const backend = createIndexedDbBackend({ databaseName })
  cleanups.push({ backend, databaseName })
  return { backend, databaseName }
}

function okSnapshot(result: SnapshotResult) {
  expect(result.outcome).toBe('ok')
  if (result.outcome !== 'ok')
    throw new Error('expected an ok snapshot')
  return result
}

function rawContains(value: unknown, needle: string): boolean {
  if (typeof value === 'string')
    return value.includes(needle)
  if (value instanceof Uint8Array)
    return decoder.decode(value).includes(needle)
  if (Array.isArray(value))
    return value.some(entry => rawContains(entry, needle))
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).some(([key, entry]) => key.includes(needle) || rawContains(entry, needle))
  return false
}

async function readRawState(databaseName: string, namespaceId: string): Promise<unknown> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('namespaces', 'readonly')
      const request = transaction.objectStore('namespaces').get(namespaceId)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }
  finally {
    database.close()
  }
}

describe('storage SDK over the real browser IndexedDB API', () => {
  it('commits atomically, keeps conditions and snapshots, and exposes committed changes', async () => {
    expect(typeof indexedDB).toBe('object')
    expect(typeof crypto.subtle).toBe('object')
    const { backend } = createBackend()
    const host = createStorageHost({
      backends: { browser: backend },
    })
    const { id } = await host.createNamespace({ backend: 'browser' })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const start = okSnapshot(await handle.snapshot()).cursor

    expect(await handle.commit({
      puts: [
        {
          key: 'alpha',
          value: bytes('one'),
        },
        {
          key: 'beta',
          value: bytes('two'),
        },
      ],
    })).toMatchObject({ outcome: 'committed', sequence: 1 })
    expect(await handle.read('alpha')).toMatchObject({
      outcome: 'found',
      value: bytes('one'),
    })
    expect(await handle.commit({
      deletes: ['alpha'],
      conditions: [
        { key: 'alpha', revision: 'not-current' },
      ],
    })).toMatchObject({ outcome: 'condition-failed' })
    expect(await handle.list()).toMatchObject({
      outcome: 'ok',
      sequence: 1,
      entries: [
        {
          key: 'alpha',
          value: bytes('one'),
        },
        {
          key: 'beta',
          value: bytes('two'),
        },
      ],
    })

    const history = await handle.readChanges(start)
    if (history.outcome !== 'ok')
      throw new Error('expected history')
    expect(history.records).toHaveLength(1)
    const afterCommit = okSnapshot(await handle.snapshot())
    expect(afterCommit.sequence).toBe(1)

    expect(await handle.clear()).toMatchObject({ outcome: 'committed', sequence: 2 })
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 2, entries: [] })
    const cleared = await handle.readChanges(history.cursor)
    if (cleared.outcome !== 'ok')
      throw new Error('expected history')
    expect(cleared.records).toEqual([
      { sequence: 2, kind: 'clear' },
    ])
  })

  it('persists across backend close and namespace reopen and resumes a saved cursor', async () => {
    const first = createBackend()
    const host = createStorageHost({
      backends: { browser: first.backend },
    })
    const { id } = await host.createNamespace({ backend: 'browser' })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('one'),
        },
      ],
    })
    const cursor = okSnapshot(await handle.snapshot()).cursor
    await first.backend.close?.()

    const reopened = createBackend(first.databaseName)
    const secondHost = createStorageHost({
      backends: { browser: reopened.backend },
    })
    await secondHost.openNamespace({ id, backend: 'browser' })
    const restored = secondHost.issueHandle(id, ['read', 'change', 'observe'])
    expect(await restored.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('one'),
    })
    await restored.commit({
      puts: [
        {
          key: 'b',
          value: bytes('two'),
        },
      ],
    })
    const resumed = await restored.readChanges(cursor)
    if (resumed.outcome !== 'ok')
      throw new Error('expected resumed history')
    expect(resumed.records.map(record => record.sequence)).toEqual([2])
  })

  it('protects a secure namespace with real Web Crypto and preserves it across rekey and reopen', async () => {
    const first = createBackend()
    const host = createStorageHost({
      backends: { browser: first.backend },
    })
    const key = bytes('browser host key')
    const { id } = await host.createNamespace({
      backend: 'browser',
      secure: { key },
    })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const start = okSnapshot(await handle.snapshot()).cursor
    await handle.commit({
      puts: [
        {
          key: 'private/name',
          value: bytes('secret payload'),
        },
      ],
    })

    expect(rawContains(await readRawState(first.databaseName, id), 'secret payload')).toBe(false)
    expect(rawContains(await readRawState(first.databaseName, id), 'private/name')).toBe(false)

    host.lock(id)
    expect(await handle.read('private/name')).toEqual({ outcome: 'unavailable' })
    expect(await host.unlock(id, bytes('wrong'))).toBe(false)
    expect(await host.unlock(id, key)).toBe(true)
    expect(await handle.read('private/name')).toMatchObject({
      outcome: 'found',
      value: bytes('secret payload'),
    })

    const nextKey = bytes('next browser host key')
    await host.changeKey(id, nextKey)
    await first.backend.close?.()

    const reopened = createBackend(first.databaseName)
    const secondHost = createStorageHost({
      backends: { browser: reopened.backend },
    })
    await secondHost.openNamespace({ id, backend: 'browser' })
    const restored = secondHost.issueHandle(id, ['read', 'observe'])
    expect(await restored.read('private/name')).toEqual({ outcome: 'unavailable' })
    expect(await secondHost.unlock(id, nextKey)).toBe(true)
    expect(await restored.read('private/name')).toMatchObject({
      outcome: 'found',
      value: bytes('secret payload'),
    })
    const resumed = await restored.readChanges(start)
    if (resumed.outcome !== 'ok')
      throw new Error('expected resumed history')
    expect(resumed.records).toHaveLength(1)
  })

  it('moves a namespace between two real IndexedDB databases and invalidates the old cursor', async () => {
    const first = createBackend()
    const second = createBackend()
    const host = createStorageHost({
      backends: { first: first.backend, second: second.backend },
    })
    const { id } = await host.createNamespace({ backend: 'first' })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const committed = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('value'),
        },
      ],
    })
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')
    const cursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'second')).toEqual({ outcome: 'moved' })
    await expect(first.backend.readState(id)).rejects.toMatchObject({ code: 'namespace-missing' })
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('value'),
      revision: committed.revisions.a,
    })
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'history-unavailable' })
    const fresh = okSnapshot(await handle.snapshot()).cursor
    expect(await handle.readChanges(fresh)).toEqual({ outcome: 'ok', records: [], cursor: fresh })
  })
})
