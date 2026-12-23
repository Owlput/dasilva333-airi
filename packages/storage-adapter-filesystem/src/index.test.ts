import type { BackendCommitRequest, BackendMutation, BackendState } from '@proj-airi/storage-sdk'

import type { FilesystemBackendOptions } from './index'

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createEmptyBackendState,
  createRecordMap,
  StorageBackendError,
} from '@proj-airi/storage-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { createFilesystemBackend } from './index'

const encoder = new TextEncoder()
const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})

async function createBackend(options: Omit<FilesystemBackendOptions, 'directory'> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'airi-storage-fs-'))
  directories.push(directory)
  return {
    backend: createFilesystemBackend({ directory, ...options }),
    directory,
  }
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

async function namespaceFile(directory: string): Promise<string> {
  const files = (await readdir(directory)).filter(file => file.endsWith('.json'))
  expect(files).toHaveLength(1)
  return join(directory, files[0])
}

describe('filesystem backend contract', () => {
  it('creates a namespace and rejects missing or duplicate namespaces', async () => {
    const { backend } = await createBackend()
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

  it('commits conditions atomically and omits no-op deletes from retained history', async () => {
    const { backend } = await createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())

    expect(await backend.commit('ns', changeSet([
      put('a', 'one', 'r1', 'first-record'),
    ])))
      .toEqual({
        outcome: 'committed',
        sequence: 1,
        revisions: { a: 'r1' },
      })
    let state = await backend.readState('ns')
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

    expect(await backend.commit('ns', {
      conditions: [
        { key: 'a', kind: 'absent' },
      ],
      mutations: [
        put('b', 'two', 'r2'),
      ],
    })).toEqual({ outcome: 'condition-failed', key: 'a' })
    expect((await backend.readState('ns')).sequence).toBe(1)

    expect(await backend.commit('ns', {
      conditions: [
        { key: 'a', kind: 'revision', revision: 'r1' },
      ],
      mutations: [
        put('a', 'updated', 'r2'),
        remove('missing', 'r3', 'should-not-appear'),
      ],
    })).toEqual({
      outcome: 'committed',
      sequence: 2,
      revisions: { a: 'r2' },
    })
    state = await backend.readState('ns')
    expect(state.history.map(entry => entry.sequence)).toEqual([1, 2])
    expect(state.history[1].recordEntries).toEqual([
      bytes('put:a'),
    ])

    expect(await backend.commit('ns', changeSet([
      remove('missing', 'r4'),
    ]))).toEqual({ outcome: 'no-change' })
    expect((await backend.readState('ns')).sequence).toBe(2)
  })

  it('enforces record, change-set and capacity limits without partial writes', async () => {
    const { backend } = await createBackend({ maxRecordBytes: 3, maxChangeSetBytes: 4, capacityBytes: 4 })
    await backend.createNamespace('ns', createEmptyBackendState())

    expect(await backend.commit('ns', changeSet([
      put('a', '1234', 'r1'),
    ]))).toEqual({ outcome: 'too-large' })
    expect(await backend.commit('ns', changeSet([
      put('a', '123', 'r1'),
      put('b', '12', 'r2'),
    ])))
      .toEqual({ outcome: 'too-large' })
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

  it('clears records into fresh tombstones with one clear record', async () => {
    const { backend } = await createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())
    await backend.commit('ns', changeSet([
      put('a', 'one', 'r1'),
      put('b', 'two', 'r2'),
    ]))

    const cleared = await backend.clear('ns', {
      recordEntry: bytes('clear-record'),
    })
    if (cleared.outcome !== 'committed')
      throw new Error('expected committed clear')
    expect(cleared.sequence).toBe(2)
    expect(Object.keys(cleared.revisions).sort()).toEqual(['a', 'b'])
    const state = await backend.readState('ns')
    expect(state.records.a).toMatchObject({ value: null, sequence: 2 })
    expect(state.records.a?.revision).not.toBe('r1')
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

  it('trims history to retention and reports the lowest usable cursor', async () => {
    const { backend } = await createBackend()
    await backend.createNamespace('ns', createEmptyBackendState(2))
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

  it('serializes concurrent commits with the namespace file lock', async () => {
    const { backend } = await createBackend()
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

  it('persists through a new backend instance, replaces state wholesale, and deletes idempotently', async () => {
    const { backend, directory } = await createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())
    await backend.commit('ns', changeSet([
      put('a', 'one', 'r1'),
    ]))

    const reopened = createFilesystemBackend({ directory })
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

  it('reports corrupt files and unavailable operations rather than partial state', async () => {
    const { backend, directory } = await createBackend()
    await backend.createNamespace('ns', createEmptyBackendState())
    await backend.commit('ns', changeSet([
      put('a', 'one', 'r1'),
    ]))
    const path = await namespaceFile(directory)

    await writeFile(path, '{ not json', 'utf8')
    await expect(backend.readState('ns')).rejects.toBeInstanceOf(StorageBackendError)
    await expect(backend.readState('ns')).rejects.toMatchObject({ code: 'corrupt' })

    await writeFile(path, JSON.stringify({
      v: 1,
      sequence: 1,
      historyFloor: 0,
      retention: null,
      records: {
        a: { value: '***', revision: 'r1', sequence: 1 },
      },
      history: [],
      meta: {},
    }), 'utf8')
    await expect(backend.readState('ns')).rejects.toMatchObject({ code: 'corrupt' })

    const unavailable = createFilesystemBackend({ directory, available: false })
    await expect(unavailable.readState('ns')).rejects.toMatchObject({ code: 'unavailable' })
  })
})
