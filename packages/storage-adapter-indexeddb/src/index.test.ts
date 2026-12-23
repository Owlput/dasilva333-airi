import type { BackendCommitRequest, BackendMutation, BackendState, StorageBackend } from '@proj-airi/storage-sdk'

import type { IndexedDbBackendOptions } from './index'

import {
  createEmptyBackendState,
  createRecordMap,
  StorageBackendError,
} from '@proj-airi/storage-sdk'
import { indexedDB } from 'fake-indexeddb'
import { afterEach, describe, expect, it } from 'vitest'

import { createIndexedDbBackend } from './index'

const encoder = new TextEncoder()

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

function createBackend(options: IndexedDbBackendOptions = {}) {
  const databaseName = options.databaseName ?? `airi-storage-test-${crypto.randomUUID()}`
  const backend = createIndexedDbBackend({ ...options, databaseName, indexedDB })
  cleanups.push({ backend, databaseName })
  return { backend, databaseName }
}

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function put(key: string, value: string, revision: string, recordEntry?: string): BackendMutation {
  return {
    key,
    kind: 'put',
    value: bytes(value),
    revision,
    recordEntry: bytes(recordEntry ?? `put:${key}`),
  }
}

function remove(key: string, revision: string, recordEntry?: string): BackendMutation {
  return {
    key,
    kind: 'delete',
    revision,
    recordEntry: bytes(recordEntry ?? `delete:${key}`),
  }
}

function changeSet(mutations: BackendMutation[]): BackendCommitRequest {
  return { conditions: [], mutations }
}

describe('indexeddb backend contract', () => {
  it('creates a namespace, reads its state, and rejects missing or duplicate namespaces', async () => {
    const { backend } = createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())

    expect(await backend.readState('ns')).toMatchObject({
      sequence: 0,
      history: [],
      historyFloor: 0,
      retention: null,
    })
    expect(await backend.limits('ns')).toEqual({
      maxRecordBytes: null,
      maxChangeSetBytes: null,
      capacityBytes: null,
      available: true,
    })

    await expect(backend.createNamespace('ns', createEmptyBackendState()))
      .rejects
      .toMatchObject({ code: 'namespace-exists' })
    await expect(backend.readState('missing'))
      .rejects
      .toMatchObject({ code: 'namespace-missing' })
  })

  it('commits conditionally and atomically, and omits no-op deletes from history', async () => {
    const { backend } = createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())

    const first = await backend.commit('ns', changeSet([
      put('a', 'one', 'r1', 'first-record'),
    ]))
    expect(first).toEqual({
      outcome: 'committed',
      sequence: 1,
      revisions: { a: 'r1' },
    })
    let state = await backend.readState('ns')
    expect(state.sequence).toBe(1)
    expect(state.records.a).toEqual({
      value: bytes('one'),
      revision: 'r1',
      sequence: 1,
    })
    expect(state.history).toEqual([
      {
        sequence: 1,
        recordEntries: [
          bytes('first-record'),
        ],
      },
    ])

    const failed = await backend.commit('ns', {
      conditions: [
        { key: 'a', kind: 'absent' },
      ],
      mutations: [
        put('b', 'two', 'r2'),
      ],
    })
    expect(failed).toEqual({ outcome: 'condition-failed', key: 'a' })
    state = await backend.readState('ns')
    expect(state.sequence).toBe(1)
    expect(state.records.b).toBeUndefined()

    const second = await backend.commit('ns', {
      conditions: [
        { key: 'a', kind: 'revision', revision: 'r1' },
      ],
      mutations: [
        put('a', 'updated', 'r2'),
        remove('missing', 'r3', 'should-not-appear'),
      ],
    })
    expect(second).toEqual({
      outcome: 'committed',
      sequence: 2,
      revisions: { a: 'r2' },
    })
    state = await backend.readState('ns')
    expect(state.history).toHaveLength(2)
    expect(state.history[1].recordEntries).toEqual([
      bytes('put:a'),
    ])

    expect(await backend.commit('ns', changeSet([
      remove('missing', 'r4'),
    ]))).toEqual({ outcome: 'no-change' })
    expect((await backend.readState('ns')).sequence).toBe(2)
  })

  it('enforces record, change-set and total capacity limits without partial writes', async () => {
    const { backend } = createBackend({ maxRecordBytes: 3, maxChangeSetBytes: 4, capacityBytes: 4 })
    await backend.createNamespace('ns', createEmptyBackendState())

    expect(await backend.commit('ns', changeSet([
      put('a', '1234', 'r1'),
    ]))).toEqual({ outcome: 'too-large' })
    expect(await backend.commit('ns', changeSet([
      put('a', '123', 'r1'),
      put('b', '12', 'r2'),
    ]))).toEqual({ outcome: 'too-large' })
    expect(await backend.commit('ns', changeSet([
      put('a', '123', 'r1'),
    ])))
      .toEqual({
        outcome: 'committed',
        sequence: 1,
        revisions: { a: 'r1' },
      })
    expect(await backend.commit('ns', changeSet([
      put('b', '12', 'r2'),
    ]))).toEqual({ outcome: 'capacity-exceeded' })
    expect(await backend.readState('ns')).toMatchObject({
      sequence: 1,
      records: {
        a: { revision: 'r1' },
      },
    })
  })

  it('clears values into tombstones with fresh revisions and one clear record', async () => {
    const { backend } = createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())
    await backend.commit('ns', changeSet([
      put('a', 'one', 'r1'),
      put('b', 'two', 'r2'),
    ]))

    const cleared = await backend.clear('ns', {
      recordEntry: bytes('clear-record'),
    })
    expect(cleared).toMatchObject({ outcome: 'committed', sequence: 2 })
    if (cleared.outcome !== 'committed')
      throw new Error('expected committed clear')
    expect(Object.keys(cleared.revisions).sort()).toEqual(['a', 'b'])
    const state = await backend.readState('ns')
    expect(state.records.a).toMatchObject({ value: null, sequence: 2 })
    expect(state.records.a?.revision).not.toBe('r1')
    expect(state.history).toHaveLength(2)
    expect(state.history[1]).toEqual({
      sequence: 2,
      recordEntries: [
        bytes('clear-record'),
      ],
    })

    expect(await backend.clear('ns', {
      recordEntry: bytes('clear-record'),
    })).toEqual({ outcome: 'no-change' })
    expect((await backend.readState('ns')).sequence).toBe(2)
  })

  it('trims retained history and reports the lowest usable cursor position', async () => {
    const { backend } = createBackend()
    const initial = createEmptyBackendState(2)
    await backend.createNamespace('ns', initial)
    await backend.commit('ns', changeSet([
      put('a', 'a', 'r1'),
    ]))
    await backend.commit('ns', changeSet([
      put('b', 'b', 'r2'),
    ]))
    await backend.commit('ns', changeSet([
      put('c', 'c', 'r3'),
    ]))

    const state = await backend.readState('ns')
    expect(state.sequence).toBe(3)
    expect(state.history.map(entry => entry.sequence)).toEqual([2, 3])
    expect(state.historyFloor).toBe(1)
  })

  it('serializes concurrent commits without losing either write', async () => {
    const { backend } = createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())

    const results = await Promise.all([
      backend.commit('ns', changeSet([
        put('a', 'a', 'r1'),
      ])),
      backend.commit('ns', changeSet([
        put('b', 'b', 'r2'),
      ])),
    ])
    expect(results.map(result => result.outcome)).toEqual(['committed', 'committed'])
    expect(results.map(result => result.outcome === 'committed'
      ? result.sequence
      : 0).sort()).toEqual([1, 2])
    const state = await backend.readState('ns')
    expect(Object.keys(state.records).sort()).toEqual(['a', 'b'])
    expect(state.sequence).toBe(2)
    expect(state.history).toHaveLength(2)
  })

  it('persists through close and reopen, replaces state wholesale, and deletes idempotently', async () => {
    const { backend, databaseName } = createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())
    await backend.commit('ns', changeSet([
      put('a', 'one', 'r1'),
    ]))
    await backend.close?.()

    const reopened = createIndexedDbBackend({ databaseName, indexedDB })
    cleanups.push({ backend: reopened, databaseName })
    const before = await reopened.readState('ns')
    expect(before.records.a).toMatchObject({
      value: bytes('one'),
      revision: 'r1',
    })

    const replacement: BackendState = {
      sequence: 7,
      records: createRecordMap(),
      history: [],
      historyFloor: 7,
      meta: createRecordMap(),
      retention: 0,
    }
    await reopened.writeState('ns', replacement)
    expect(await reopened.readState('ns')).toEqual(replacement)

    await reopened.deleteNamespace('ns')
    await reopened.deleteNamespace('ns')
    await expect(reopened.readState('ns')).rejects.toMatchObject({ code: 'namespace-missing' })
    await expect(reopened.writeState('missing', replacement)).rejects.toMatchObject({ code: 'namespace-missing' })
  })

  it('reports corrupt stored data and unavailable operations instead of returning a partial state', async () => {
    const { backend, databaseName } = createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())
    await backend.commit('ns', changeSet([
      put('a', 'one', 'r1'),
    ]))

    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('namespaces', 'readwrite')
      transaction.objectStore('namespaces').put({ broken: true }, 'broken')
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
    })
    database.close()

    await expect(backend.readState('broken')).rejects.toBeInstanceOf(StorageBackendError)
    await expect(backend.readState('broken')).rejects.toMatchObject({ code: 'corrupt' })

    const unavailable = createIndexedDbBackend({ databaseName, indexedDB, available: false })
    cleanups.push({ backend: unavailable, databaseName })
    await expect(unavailable.readState('ns')).rejects.toMatchObject({ code: 'unavailable' })
  })
})
