import type { SnapshotResult, StorageBackend, StorageHandle } from '@proj-airi/storage-sdk'

import { createStorageHost } from '@proj-airi/storage-sdk'
import { indexedDB } from 'fake-indexeddb'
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

function createBackend(databaseName = `airi-storage-integration-${crypto.randomUUID()}`) {
  const backend = createIndexedDbBackend({ databaseName, indexedDB })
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

describe('storage SDK over IndexedDB', () => {
  it('commits, snapshots, observes, and moves a namespace to another database', async () => {
    const first = createBackend()
    const second = createBackend()
    const host = createStorageHost({
      backends: { first: first.backend, second: second.backend },
    })
    const { id } = await host.createNamespace({ backend: 'first' })
    const handle: StorageHandle = host.issueHandle(id, ['read', 'change', 'observe'])
    const start = okSnapshot(await handle.snapshot()).cursor

    const committed = await handle.commit({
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
    })
    expect(committed).toMatchObject({ outcome: 'committed', sequence: 1 })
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
    expect(await handle.commit({
      deletes: ['alpha'],
      conditions: [
        { key: 'alpha', revision: 'not-current' },
      ],
    })).toMatchObject({ outcome: 'condition-failed' })

    const history = await handle.readChanges(start)
    if (history.outcome !== 'ok')
      throw new Error('expected history')
    expect(history.records).toHaveLength(1)
    expect(history.records[0]).toMatchObject({ sequence: 1, kind: 'change' })
    const movedCursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'second')).toEqual({ outcome: 'moved' })
    await expect(first.backend.readState(id)).rejects.toMatchObject({ code: 'namespace-missing' })
    expect(await handle.read('beta')).toMatchObject({
      outcome: 'found',
      value: bytes('two'),
    })
    expect(await handle.readChanges(movedCursor)).toEqual({ outcome: 'history-unavailable' })

    const newCursor = okSnapshot(await handle.snapshot()).cursor
    expect(await handle.commit({
      puts: [
        {
          key: 'gamma',
          value: bytes('three'),
        },
      ],
    })).toMatchObject({
      outcome: 'committed',
      sequence: 2,
    })
    const resumed = await handle.readChanges(newCursor)
    if (resumed.outcome !== 'ok')
      throw new Error('expected resumed history')
    expect(resumed.records.map(record => record.sequence)).toEqual([2])
  })

  it('reopens an existing namespace and resumes from a saved cursor', async () => {
    const first = createBackend()
    const host = createStorageHost({
      backends: { first: first.backend },
    })
    const { id } = await host.createNamespace({ backend: 'first' })
    const firstHandle = host.issueHandle(id, ['read', 'change', 'observe'])
    await firstHandle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('one'),
        },
      ],
    })
    const cursor = okSnapshot(await firstHandle.snapshot()).cursor
    await first.backend.close?.()

    const reopened = createBackend(first.databaseName)
    const secondHost = createStorageHost({
      backends: { first: reopened.backend },
    })
    await secondHost.openNamespace({ id, backend: 'first' })
    const secondHandle = secondHost.issueHandle(id, ['read', 'change', 'observe'])
    expect(await secondHandle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('one'),
    })
    await secondHandle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('two'),
        },
      ],
    })
    const resumed = await secondHandle.readChanges(cursor)
    if (resumed.outcome !== 'ok')
      throw new Error('expected resumed history')
    expect(resumed.records.map(record => record.sequence)).toEqual([2])
  })

  it('keeps a secure namespace protected in IndexedDB across key change, lock and reopen', async () => {
    const first = createBackend()
    const host = createStorageHost({
      backends: { first: first.backend },
    })
    const key = bytes('indexeddb host key')
    const { id } = await host.createNamespace({
      backend: 'first',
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
    expect(await host.unlock(id, key)).toBe(true)
    expect(await handle.read('private/name')).toMatchObject({
      outcome: 'found',
      value: bytes('secret payload'),
    })

    const nextKey = bytes('next indexeddb host key')
    await host.changeKey(id, nextKey)
    expect(await host.unlock(id, key)).toBe(false)
    await first.backend.close?.()

    const reopened = createBackend(first.databaseName)
    const secondHost = createStorageHost({
      backends: { first: reopened.backend },
    })
    await secondHost.openNamespace({ id, backend: 'first' })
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
})
