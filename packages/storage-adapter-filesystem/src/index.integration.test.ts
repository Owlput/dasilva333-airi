import type { SnapshotResult, StorageBackend } from '@proj-airi/storage-sdk'

import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { createIndexedDbBackend } from '@proj-airi/storage-adapter-indexeddb'
import { createEmptyBackendState, createStorageHost } from '@proj-airi/storage-sdk'
import { indexedDB } from 'fake-indexeddb'
import { afterEach, describe, expect, it } from 'vitest'

import { createFilesystemBackend } from './index'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const execFileAsync = promisify(execFile)
const workerScript = fileURLToPath(new URL('./testing/cross-process-writer.ts', import.meta.url))
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const directories: string[] = []
const databases: Array<{ backend: StorageBackend, databaseName: string }> = []

afterEach(async () => {
  for (const { backend, databaseName } of databases.splice(0)) {
    await backend.close?.()
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(databaseName)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    })
  }
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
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

async function createFilesystem() {
  const directory = await mkdtemp(join(tmpdir(), 'airi-storage-integration-fs-'))
  directories.push(directory)
  return {
    directory,
    backend: createFilesystemBackend({ directory }),
  }
}

function createIndexedDb() {
  const databaseName = `airi-storage-fs-integration-${crypto.randomUUID()}`
  const backend = createIndexedDbBackend({ databaseName, indexedDB })
  databases.push({ backend, databaseName })
  return { backend, databaseName }
}

describe('storage SDK over filesystem adapters', () => {
  it('locks commits across separate processes instead of relying on in-process ordering', async () => {
    const files = await createFilesystem()
    await files.backend.createNamespace('shared', createEmptyBackendState())
    const workers = 4
    const commitsPerWorker = 6

    await Promise.all(Array.from({ length: workers }, (_, worker) =>
      execFileAsync(
        process.execPath,
        [
          '--import',
          'tsx',
          workerScript,
          files.directory,
          String(worker),
          String(commitsPerWorker),
        ],
        { cwd: packageRoot, timeout: 30_000 },
      )))

    const state = await files.backend.readState('shared')
    expect(state.sequence).toBe(workers * commitsPerWorker)
    expect(state.history).toHaveLength(workers * commitsPerWorker)
    expect(Object.keys(state.records)).toHaveLength(workers * commitsPerWorker)
    for (let worker = 0; worker < workers; worker++) {
      for (let index = 0; index < commitsPerWorker; index++)
        expect(state.records[`worker-${worker}-${index}`]).toBeDefined()
    }
  }, 30_000)

  it('runs atomic commits, snapshots and history, then resumes after reopening a namespace', async () => {
    const files = await createFilesystem()
    const host = createStorageHost({
      backends: { files: files.backend },
    })
    const { id } = await host.createNamespace({ backend: 'files', retention: 5 })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const start = okSnapshot(await handle.snapshot()).cursor

    const first = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('one'),
        },
      ],
    })
    if (first.outcome !== 'committed')
      throw new Error('expected committed')
    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('two'),
        },
        {
          key: 'b',
          value: bytes('two'),
        },
      ],
      conditions: [
        { key: 'a', revision: 'not-current' },
      ],
    })).toMatchObject({ outcome: 'condition-failed' })
    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('two'),
        },
      ],
      conditions: [
        { key: 'a', revision: first.revisions.a },
      ],
    })).toMatchObject({ outcome: 'committed', sequence: 2 })

    const reopened = createFilesystemBackend({ directory: files.directory })
    const secondHost = createStorageHost({
      backends: { files: reopened },
    })
    await secondHost.openNamespace({ id, backend: 'files' })
    const restored = secondHost.issueHandle(id, ['read', 'change', 'observe'])
    expect(await restored.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('two'),
    })
    expect(await restored.commit({
      puts: [
        {
          key: 'c',
          value: bytes('three'),
        },
      ],
    })).toMatchObject({
      outcome: 'committed',
      sequence: 3,
    })
    const resumed = await restored.readChanges(start)
    if (resumed.outcome !== 'ok')
      throw new Error('expected resumed history')
    expect(resumed.records.map(record => record.sequence)).toEqual([1, 2, 3])
  })

  it('moves a namespace between filesystem and IndexedDB and back, invalidating each old epoch', async () => {
    const files = await createFilesystem()
    const indexed = createIndexedDb()
    const host = createStorageHost({
      backends: { files: files.backend, indexed: indexed.backend },
    })
    const { id } = await host.createNamespace({ backend: 'files' })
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
    const fileCursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'indexed')).toEqual({ outcome: 'moved' })
    await expect(files.backend.readState(id)).rejects.toMatchObject({ code: 'namespace-missing' })
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('value'),
      revision: committed.revisions.a,
    })
    expect(await handle.readChanges(fileCursor)).toEqual({ outcome: 'history-unavailable' })
    const indexedCursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'files')).toEqual({ outcome: 'moved' })
    await expect(indexed.backend.readState(id)).rejects.toMatchObject({ code: 'namespace-missing' })
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('value'),
      revision: committed.revisions.a,
    })
    expect(await handle.readChanges(indexedCursor)).toEqual({ outcome: 'history-unavailable' })
    expect(await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })).toMatchObject({
      outcome: 'committed',
      sequence: 2,
    })
  })

  it('moves a secure namespace from filesystem to IndexedDB without exposing plaintext', async () => {
    const files = await createFilesystem()
    const indexed = createIndexedDb()
    const host = createStorageHost({
      backends: { files: files.backend, indexed: indexed.backend },
    })
    const key = bytes('cross-adapter key')
    const { id } = await host.createNamespace({
      backend: 'files',
      secure: { key },
    })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const committed = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('secret payload'),
        },
      ],
    })
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')
    const cursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'indexed')).toEqual({ outcome: 'moved' })
    const stored = await indexed.backend.readState(id)
    expect(rawContains(stored, 'secret payload')).toBe(false)
    expect(Object.keys(stored.records)).not.toContain('a')
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'history-unavailable' })
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('secret payload'),
      revision: committed.revisions.a,
    })
    host.lock(id)
    expect(await handle.read('a')).toEqual({ outcome: 'unavailable' })
    expect(await host.unlock(id, key)).toBe(true)
    expect(await handle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('secret payload'),
    })
  })
})
