import type { StorageBackend } from './backend'
import type { SnapshotResult } from './types'

import { describe, expect, it, vi } from 'vitest'

import { StorageHostError, createStorageHost } from './host'
import { createMemoryBackend } from './testing/memory-backend'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

function text(value: Uint8Array): string {
  return decoder.decode(value)
}

function setup() {
  const memory = createMemoryBackend()
  const host = createStorageHost({
    backends: { memory },
  })
  return { memory, host }
}

async function open(host = setup().host, options: { id?: string, retention?: number | null } = {}) {
  const created = await host.createNamespace({ backend: 'memory', ...options })
  return {
    id: created.id,
    handle: host.issueHandle(created.id, ['read', 'change', 'observe']),
  }
}

function okSnapshot(result: SnapshotResult) {
  expect(result.outcome).toBe('ok')
  if (result.outcome !== 'ok')
    throw new Error('expected an ok snapshot')
  return result
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

describe('namespaces and authority', () => {
  it('starts empty at sequence zero and distinguishes never-written from deleted records', async () => {
    const { host } = setup()
    const { id, handle } = await open(host)

    expect(await handle.read('missing')).toEqual({ outcome: 'not-found', reason: 'never-written' })
    expect(await handle.list()).toEqual({ outcome: 'ok', sequence: 0, entries: [] })
    const empty = okSnapshot(await handle.snapshot())
    expect(empty.sequence).toBe(0)
    expect(empty.entries).toEqual([])

    const put = await handle.commit({
      puts: [
        {
          key: 'alpha',
          value: bytes('one'),
        },
      ],
    })
    expect(put.outcome).toBe('committed')
    const revision = put.outcome === 'committed'
      ? put.revisions.alpha
      : ''
    expect(revision).toEqual(expect.any(String))
    expect(await handle.read('alpha')).toEqual({
      outcome: 'found',
      value: bytes('one'),
      revision,
    })

    const deleted = await handle.commit({
      deletes: ['alpha'],
    })
    expect(deleted.outcome).toBe('committed')
    const deletedRevision = deleted.outcome === 'committed'
      ? deleted.revisions.alpha
      : ''
    expect(deletedRevision).not.toBe(revision)
    expect(await handle.read('alpha')).toEqual({ outcome: 'not-found', reason: 'deleted', revision: deletedRevision })
    expect(await handle.list()).toEqual({ outcome: 'ok', sequence: 2, entries: [] })
    expect(okSnapshot(await handle.snapshot()).entries).toEqual([])
    expect(await handle.read('still-missing')).toEqual({ outcome: 'not-found', reason: 'never-written' })

    const stored = (await handle.read('alpha'))
    expect(stored.outcome).toBe('not-found')
    expect(id).toEqual(expect.any(String))
  })

  it('denies every use a handle was not granted', async () => {
    const { host } = setup()
    const { id, handle } = await open(host)
    await handle.commit({
      puts: [
        {
          key: 'seed',
          value: bytes('v'),
        },
      ],
    })
    const cursor = okSnapshot(await handle.snapshot()).cursor
    const listener = vi.fn()

    const readOnly = host.issueHandle(id, ['read'])
    expect(await readOnly.read('seed')).toMatchObject({ outcome: 'found' })
    expect(await readOnly.list()).toMatchObject({ outcome: 'ok' })
    expect(await readOnly.snapshot()).toMatchObject({ outcome: 'ok' })
    expect(await readOnly.commit({
      puts: [
        {
          key: 'x',
          value: bytes('x'),
        },
      ],
    })).toEqual({ outcome: 'denied' })
    expect(await readOnly.clear()).toEqual({ outcome: 'denied' })
    expect(await readOnly.readChanges(cursor)).toEqual({ outcome: 'denied' })
    expect(() => readOnly.subscribe(listener)).toThrow(StorageHostError)

    const changeOnly = host.issueHandle(id, ['change'])
    expect(await changeOnly.read('seed')).toEqual({ outcome: 'denied' })
    expect(await changeOnly.list()).toEqual({ outcome: 'denied' })
    expect(await changeOnly.snapshot()).toEqual({ outcome: 'denied' })
    expect(await changeOnly.readChanges(cursor)).toEqual({ outcome: 'denied' })
    expect(await changeOnly.commit({
      puts: [
        {
          key: 'x',
          value: bytes('x'),
        },
      ],
    })).toMatchObject({ outcome: 'committed' })
    expect(() => changeOnly.subscribe(listener)).toThrow(StorageHostError)

    const observeOnly = host.issueHandle(id, ['observe'])
    expect(await observeOnly.read('seed')).toEqual({ outcome: 'denied' })
    expect(await observeOnly.list()).toEqual({ outcome: 'denied' })
    expect(await observeOnly.snapshot()).toEqual({ outcome: 'denied' })
    expect(await observeOnly.readChanges(cursor)).toMatchObject({ outcome: 'ok' })
    expect(observeOnly.subscribe(listener)).toEqual(expect.any(Function))
  })

  it('revokes a handle for later operations without rolling back committed changes', async () => {
    const { host } = setup()
    const { id, handle } = await open(host)
    const other = host.issueHandle(id, ['read'])
    await handle.commit({
      puts: [
        {
          key: 'kept',
          value: bytes('value'),
        },
      ],
    })

    host.revokeHandle(handle)
    expect(await handle.commit({
      puts: [
        {
          key: 'never',
          value: bytes('x'),
        },
      ],
    })).toEqual({ outcome: 'denied' })
    expect(await handle.read('kept')).toEqual({ outcome: 'denied' })
    expect(await other.read('kept')).toMatchObject({ outcome: 'found' })

    const fresh = host.issueHandle(id, ['read'])
    expect(await fresh.read('kept')).toMatchObject({ outcome: 'found' })
  })

  it('isolates namespaces and treats separators in keys as part of the key', async () => {
    const { host } = setup()
    const first = await open(host)
    const second = await open(host)

    await first.handle.commit({
      puts: [
        {
          key: 'a/b:c\\d',
          value: bytes('first'),
        },
      ],
    })
    expect(await second.handle.read('a/b:c\\d')).toEqual({ outcome: 'not-found', reason: 'never-written' })
    expect(await second.handle.list()).toEqual({ outcome: 'ok', sequence: 0, entries: [] })

    const firstCursor = okSnapshot(await first.handle.snapshot()).cursor
    expect(await second.handle.readChanges(firstCursor)).toEqual({ outcome: 'history-unavailable' })
    expect(await first.handle.list()).toMatchObject({
      outcome: 'ok',
      entries: [
        {
          key: 'a/b:c\\d',
          value: bytes('first'),
        },
      ],
    })
    expect(first.id).not.toBe(second.id)
  })

  it('destroying a namespace invalidates handles and removes its records', async () => {
    const { host, memory } = setup()
    const { id, handle } = await open(host)
    await handle.commit({
      puts: [
        {
          key: 'gone',
          value: bytes('bye'),
        },
      ],
    })
    const cursor = okSnapshot(await handle.snapshot()).cursor

    await host.destroyNamespace(id)

    expect(await handle.read('gone')).toEqual({ outcome: 'denied' })
    expect(await handle.commit({
      puts: [
        {
          key: 'x',
          value: bytes('x'),
        },
      ],
    })).toEqual({ outcome: 'denied' })
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'denied' })
    expect(await handle.snapshot()).toEqual({ outcome: 'denied' })
    expect(() => host.issueHandle(id, ['read'])).toThrowError(StorageHostError)
    expect(memory.stateOf(id)).toBeUndefined()

    const recreated = await open(host, { id })
    expect(await recreated.handle.read('gone')).toEqual({ outcome: 'not-found', reason: 'never-written' })
  })
})

describe('records and atomic change sets', () => {
  it('returns a sequence and revision, copies opaque bytes, and gives equal values new revisions', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    const input = bytes('hello')
    const first = await handle.commit({
      puts: [
        { key: 'a', value: input },
      ],
    })
    expect(first).toMatchObject({ outcome: 'committed', sequence: 1 })
    if (first.outcome !== 'committed')
      throw new Error('expected committed')

    input[0] = 0
    const found = await handle.read('a')
    if (found.outcome !== 'found')
      throw new Error('expected found')
    expect(text(found.value)).toBe('hello')
    found.value[0] = 0
    const again = await handle.read('a')
    if (again.outcome !== 'found')
      throw new Error('expected found')
    expect(text(again.value)).toBe('hello')

    const second = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('hello'),
        },
      ],
    })
    if (second.outcome !== 'committed')
      throw new Error('expected committed')
    expect(second.sequence).toBe(2)
    expect(second.revisions.a).not.toBe(first.revisions.a)
  })

  it('applies conditions at one commit point and leaves all mutations invisible on failure', async () => {
    const { host } = setup()
    const { handle } = await open(host)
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
      ],
      deletes: ['b'],
      conditions: [
        { key: 'a', revision: 'not-the-revision' },
      ],
    })).toMatchObject({ outcome: 'condition-failed' })
    expect(await handle.list()).toMatchObject({
      outcome: 'ok',
      sequence: 1,
      entries: [
        {
          key: 'a',
          value: bytes('one'),
        },
      ],
    })

    expect(await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('new'),
        },
      ],
      conditions: [
        { key: 'a', absent: true },
      ],
    })).toMatchObject({ outcome: 'condition-failed' })
    expect(await handle.read('b')).toEqual({ outcome: 'not-found', reason: 'never-written' })

    const passed = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('two'),
        },
      ],
      deletes: ['b'],
      conditions: [
        { key: 'a', revision: first.revisions.a },
      ],
    })
    expect(passed).toMatchObject({ outcome: 'committed', sequence: 2 })
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('two'),
      revision: passed.outcome === 'committed'
        ? passed.revisions.a
        : '',
    })
  })

  it('tombstones advance revisions, satisfy conditions, and stay out of enumeration', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    const original = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('value'),
        },
      ],
    })
    if (original.outcome !== 'committed')
      throw new Error('expected committed')
    const deleted = await handle.commit({
      deletes: ['a'],
    })
    if (deleted.outcome !== 'committed')
      throw new Error('expected committed')
    expect(deleted.revisions.a).not.toBe(original.revisions.a)

    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('older condition'),
        },
      ],
      conditions: [
        { key: 'a', revision: original.revisions.a },
      ],
    })).toMatchObject({ outcome: 'condition-failed' })

    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('back'),
        },
      ],
      conditions: [
        { key: 'a', revision: deleted.revisions.a },
      ],
    })).toMatchObject({ outcome: 'committed' })
  })

  it('a no-op delete consumes no sequence and is omitted when the set has other mutations', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })

    expect(await handle.commit({
      deletes: ['absent'],
    })).toEqual({ outcome: 'no-change' })
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 1 })

    const before = okSnapshot(await handle.snapshot())
    const mixed = await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
      deletes: ['absent'],
    })
    expect(mixed).toMatchObject({ outcome: 'committed', sequence: 2 })
    if (mixed.outcome !== 'committed')
      throw new Error('expected committed')
    expect(Object.keys(mixed.revisions)).toEqual(['b'])

    const changes = await handle.readChanges(before.cursor)
    expect(changes.outcome).toBe('ok')
    if (changes.outcome !== 'ok')
      throw new Error('expected changes')
    expect(changes.records).toEqual([
      {
        sequence: 2,
        kind: 'change',
        entries: [
          { key: 'b', kind: 'put', revision: mixed.revisions.b },
        ],
      },
    ])
  })

  it('clears all records with one change record and treats an empty clear as no change', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })
    const before = okSnapshot(await handle.snapshot())

    const cleared = await handle.clear()
    expect(cleared).toMatchObject({ outcome: 'committed', sequence: 2 })
    if (cleared.outcome !== 'committed')
      throw new Error('expected committed')
    expect(Object.keys(cleared.revisions).sort()).toEqual(['a', 'b'])
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 2, entries: [] })
    expect(await handle.read('a')).toEqual({
      outcome: 'not-found',
      reason: 'deleted',
      revision: cleared.revisions.a,
    })

    const changes = await handle.readChanges(before.cursor)
    expect(changes).toEqual({
      outcome: 'ok',
      records: [
        { sequence: 2, kind: 'clear' },
      ],
      cursor: expect.any(String),
    })
    expect(await handle.clear()).toEqual({ outcome: 'no-change' })
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 2 })
  })

  it('rejects malformed change sets before touching the namespace', async () => {
    const { host } = setup()
    const { handle } = await open(host)

    await expect(handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
        {
          key: 'a',
          value: bytes('b'),
        },
      ],
    }))
      .rejects
      .toMatchObject({ code: 'invalid-request' })
    await expect(handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
      deletes: ['a'],
    }))
      .rejects
      .toMatchObject({ code: 'invalid-request' })
    await expect(handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
      conditions: [
        { key: 'a', absent: true },
        { key: 'a', revision: 'r' },
      ],
    })).rejects.toMatchObject({ code: 'invalid-request' })
    await expect(handle.commit({
      puts: [
        { key: 'a', value: 'not bytes' as unknown as Uint8Array },
      ],
    }))
      .rejects
      .toMatchObject({ code: 'invalid-request' })
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 0, entries: [] })
  })

  it('exposes limits and refuses oversized records and change sets without partial writes', async () => {
    const memory = createMemoryBackend({ maxRecordBytes: 4, maxChangeSetBytes: 6 })
    const host = createStorageHost({
      backends: { memory },
    })
    const { handle } = await open(host)

    expect(await handle.limits()).toEqual({
      outcome: 'ok',
      limits: {
        maxRecordBytes: 4,
        maxChangeSetBytes: 6,
        capacityBytes: null,
        available: true,
      },
    })

    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('12345'),
        },
      ],
    })).toEqual({ outcome: 'too-large' })
    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('1234'),
        },
        {
          key: 'b',
          value: bytes('1234'),
        },
      ],
    })).toEqual({ outcome: 'too-large' })
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 0, entries: [] })

    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('1234'),
        },
      ],
    })).toMatchObject({ outcome: 'committed' })
    memory.setLimits({ capacityBytes: 5 })
    expect(await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('ab'),
        },
      ],
    })).toEqual({ outcome: 'capacity-exceeded' })
    expect(await handle.list()).toMatchObject({
      outcome: 'ok',
      sequence: 1,
      entries: [
        {
          key: 'a',
          value: bytes('1234'),
        },
      ],
    })
  })

  it('reports an unknown commit outcome and lets a later read establish whether it took effect', async () => {
    const memory = createMemoryBackend()
    let loseAcknowledgement = false
    const backend: StorageBackend = {
      ...memory,
      async commit(namespaceId, request) {
        const result = await memory.commit(namespaceId, request)
        if (loseAcknowledgement)
          throw new Error('the acknowledgement was lost')
        return result
      },
    }
    const host = createStorageHost({
      backends: { memory: backend },
    })
    const { id } = await host.createNamespace({ backend: 'memory' })
    const handle = host.issueHandle(id, ['read', 'change'])
    loseAcknowledgement = true

    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('yes'),
        },
      ],
    })).toEqual({ outcome: 'unknown' })
    expect(await handle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('yes'),
    })

    loseAcknowledgement = false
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
})

describe('enumeration, snapshots and observation', () => {
  it('keeps each enumeration and snapshot at the position it observed', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })
    const before = okSnapshot(await handle.snapshot())
    await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })

    expect(before.sequence).toBe(1)
    expect(before.entries).toEqual([
      {
        key: 'a',
        value: bytes('a'),
        revision: expect.any(String),
      },
    ])
    expect(await handle.list()).toMatchObject({
      outcome: 'ok',
      sequence: 2,
      entries: [
        { key: 'a' },
        { key: 'b' },
      ],
    })

    const after = okSnapshot(await handle.snapshot())
    expect(after.sequence).toBe(2)
    expect(after.cursor).not.toBe(before.cursor)
    const changes = await handle.readChanges(before.cursor)
    if (changes.outcome !== 'ok')
      throw new Error('expected changes')
    expect(changes.records.map(record => record.sequence)).toEqual([2])
  })

  it('does not let a commit made while a snapshot is read enter that snapshot', async () => {
    const memory = createMemoryBackend()
    const readStarted = deferred()
    const releaseRead = deferred()
    let delayNextRead = false
    const backend: StorageBackend = {
      ...memory,
      async readState(namespaceId) {
        const state = await memory.readState(namespaceId)
        if (delayNextRead) {
          delayNextRead = false
          readStarted.resolve()
          await releaseRead.promise
        }
        return state
      },
    }
    const host = createStorageHost({
      backends: { memory: backend },
    })
    const { id } = await host.createNamespace({ backend: 'memory' })
    const handle = host.issueHandle(id, ['read', 'change'])
    await handle.commit({
      puts: [
        {
          key: 'before',
          value: bytes('1'),
        },
      ],
    })

    delayNextRead = true
    const pendingSnapshot = handle.snapshot()
    await readStarted.promise
    expect(await handle.commit({
      puts: [
        {
          key: 'during',
          value: bytes('2'),
        },
      ],
    })).toMatchObject({
      outcome: 'committed',
      sequence: 2,
    })
    releaseRead.resolve()

    const snapshot = okSnapshot(await pendingSnapshot)
    expect(snapshot.sequence).toBe(1)
    expect(snapshot.entries.map(entry => entry.key)).toEqual(['before'])
  })

  it('reads records after a cursor in order, honors a limit, and never mutates the caller cursor', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    const start = okSnapshot(await handle.snapshot()).cursor
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })
    await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })
    await handle.commit({
      puts: [
        {
          key: 'c',
          value: bytes('c'),
        },
      ],
    })

    const firstPage = await handle.readChanges(start, { limit: 2 })
    if (firstPage.outcome !== 'ok')
      throw new Error('expected changes')
    expect(firstPage.records.map(record => record.sequence)).toEqual([1, 2])
    expect(firstPage.records[0]).toEqual({
      sequence: 1,
      kind: 'change',
      entries: [
        {
          key: 'a',
          kind: 'put',
          revision: expect.any(String),
        },
      ],
    })

    const rest = await handle.readChanges(firstPage.cursor)
    if (rest.outcome !== 'ok')
      throw new Error('expected changes')
    expect(rest.records.map(record => record.sequence)).toEqual([3])
    expect(await handle.readChanges(rest.cursor)).toEqual({ outcome: 'ok', records: [], cursor: rest.cursor })

    const repeated = await handle.readChanges(start)
    if (repeated.outcome !== 'ok')
      throw new Error('expected changes')
    expect(repeated.records.map(record => record.sequence)).toEqual([1, 2, 3])
  })

  it('gives each observer an independent cursor', async () => {
    const { host } = setup()
    const { id, handle } = await open(host)
    const start = okSnapshot(await handle.snapshot()).cursor
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })
    const firstObserver = host.issueHandle(id, ['observe'])
    const secondObserver = host.issueHandle(id, ['observe'])

    const first = await firstObserver.readChanges(start)
    const second = await secondObserver.readChanges(start)
    expect(first).toMatchObject({ outcome: 'ok' })
    if (first.outcome !== 'ok' || second.outcome !== 'ok')
      throw new Error('expected changes')
    expect(first.records).toEqual(second.records)
    expect(await secondObserver.readChanges(start)).toMatchObject({ outcome: 'ok' })
    expect(await firstObserver.readChanges(first.cursor)).toEqual({
      outcome: 'ok',
      records: [],
      cursor: first.cursor,
    })
  })

  it('reports unavailable history for a cursor that fell behind retention instead of skipping records', async () => {
    const { host } = setup()
    const { handle } = await open(host, { retention: 2 })
    const start = okSnapshot(await handle.snapshot()).cursor
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })
    const afterFirst = okSnapshot(await handle.snapshot()).cursor
    await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })
    await handle.commit({
      puts: [
        {
          key: 'c',
          value: bytes('c'),
        },
      ],
    })

    expect(await handle.readChanges(start)).toEqual({ outcome: 'history-unavailable' })
    const retained = await handle.readChanges(afterFirst)
    if (retained.outcome !== 'ok')
      throw new Error('expected changes')
    expect(retained.records.map(record => record.sequence)).toEqual([2, 3])

    await handle.commit({
      puts: [
        {
          key: 'd',
          value: bytes('d'),
        },
      ],
    })
    expect(await handle.readChanges(afterFirst)).toEqual({ outcome: 'history-unavailable' })
    const newest = okSnapshot(await handle.snapshot()).cursor
    expect(await handle.readChanges(newest)).toEqual({ outcome: 'ok', records: [], cursor: newest })
  })

  it('treats malformed, other-namespace and ended-epoch cursors as history unavailable', async () => {
    const { host } = setup()
    const first = await open(host)
    const second = await open(host)
    const cursor = okSnapshot(await first.handle.snapshot()).cursor
    const secondCursor = okSnapshot(await second.handle.snapshot()).cursor

    expect(await first.handle.readChanges('not-a-cursor')).toEqual({ outcome: 'history-unavailable' })
    expect(await first.handle.readChanges(secondCursor)).toEqual({ outcome: 'history-unavailable' })
    expect(await first.handle.readChanges(`${cursor}x`)).toEqual({ outcome: 'history-unavailable' })
  })

  it('notifications are only hints: failures and absent observers cannot affect commits', async () => {
    const { host } = setup()
    const { handle } = await open(host)
    const listener = vi.fn()
    const unsubscribe = handle.subscribe(listener)

    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })).toMatchObject({ outcome: 'committed' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
      conditions: [
        { key: 'a', revision: 'wrong' },
      ],
    }))
      .toMatchObject({ outcome: 'condition-failed' })
    expect(await handle.commit({
      deletes: ['missing'],
    })).toEqual({ outcome: 'no-change' })
    expect(listener).toHaveBeenCalledTimes(1)

    const throwing = vi.fn(() => {
      throw new Error('observer failed')
    })
    handle.subscribe(throwing)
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
    expect(throwing).toHaveBeenCalledTimes(1)
    expect(await handle.commit({
      puts: [
        {
          key: 'c',
          value: bytes('c'),
        },
      ],
    })).toMatchObject({
      outcome: 'committed',
      sequence: 3,
    })

    unsubscribe()
    const callsBefore = listener.mock.calls.length
    await handle.commit({
      puts: [
        {
          key: 'd',
          value: bytes('d'),
        },
      ],
    })
    expect(listener.mock.calls.length).toBe(callsBefore)
  })
})

describe('backend moves and reopening', () => {
  it('moves records and revisions to another backend, starts a new epoch, and removes the old copy', async () => {
    const source = createMemoryBackend()
    const target = createMemoryBackend()
    const host = createStorageHost({
      backends: { source, target },
    })
    const { id } = await host.createNamespace({ backend: 'source' })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const committed = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')
    const cursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'target')).toEqual({ outcome: 'moved' })
    expect(source.stateOf(id)).toBeUndefined()
    expect(target.stateOf(id)).toMatchObject({ sequence: 1 })

    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('a'),
      revision: committed.revisions.a,
    })
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'history-unavailable' })

    const newCursor = okSnapshot(await handle.snapshot()).cursor
    expect(await handle.readChanges(newCursor)).toEqual({ outcome: 'ok', records: [], cursor: newCursor })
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
    expect(target.stateOf(id)).toMatchObject({ sequence: 2 })
    expect(source.stateOf(id)).toBeUndefined()

    const history = await handle.readChanges(newCursor)
    if (history.outcome !== 'ok')
      throw new Error('expected changes')
    expect(history.records.map(record => record.sequence)).toEqual([2])
  })

  it('keeps the old binding and epoch when the target cannot hold the namespace', async () => {
    const source = createMemoryBackend()
    const target = createMemoryBackend({ capacityBytes: 1 })
    const host = createStorageHost({
      backends: { source, target },
    })
    const { id } = await host.createNamespace({ backend: 'source' })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('larger than one'),
        },
      ],
    })
    const cursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'target')).toEqual({ outcome: 'failed', reason: 'capacity-exceeded' })
    expect(await handle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('larger than one'),
    })
    expect(await handle.readChanges(cursor)).toMatchObject({ outcome: 'ok' })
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
    expect(target.stateOf(id)).toBeUndefined()
    expect(source.stateOf(id)).toMatchObject({ sequence: 2 })
  })

  it('refuses new operations while moving and waits for an operation already in progress', async () => {
    const source = createMemoryBackend()
    const target = createMemoryBackend()
    const readStarted = deferred()
    const releaseRead = deferred()
    let delayNextRead = true
    const delayedSource: StorageBackend = {
      ...source,
      async readState(namespaceId) {
        const state = await source.readState(namespaceId)
        if (delayNextRead) {
          delayNextRead = false
          readStarted.resolve()
          await releaseRead.promise
        }
        return state
      },
    }
    const host = createStorageHost({
      backends: { source: delayedSource, target },
    })
    const { id } = await host.createNamespace({ backend: 'source' })
    const handle = host.issueHandle(id, ['read', 'change'])
    await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })

    delayNextRead = true
    const pendingRead = handle.read('a')
    await readStarted.promise
    const move = host.moveNamespace(id, 'target')
    expect(await handle.read('a')).toEqual({ outcome: 'unavailable' })
    releaseRead.resolve()

    expect(await pendingRead).toMatchObject({
      outcome: 'found',
      value: bytes('a'),
    })
    expect(await move).toEqual({ outcome: 'moved' })
    expect(await handle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('a'),
    })
  })

  it('reopens an existing namespace with the same epoch so a cursor can resume', async () => {
    const memory = createMemoryBackend()
    const firstHost = createStorageHost({
      backends: { memory },
    })
    const { id } = await firstHost.createNamespace({ backend: 'memory' })
    const firstHandle = firstHost.issueHandle(id, ['read', 'change', 'observe'])
    await firstHandle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('a'),
        },
      ],
    })
    const cursor = okSnapshot(await firstHandle.snapshot()).cursor

    const secondHost = createStorageHost({
      backends: { memory },
    })
    await secondHost.openNamespace({ id, backend: 'memory' })
    const secondHandle = secondHost.issueHandle(id, ['read', 'change', 'observe'])
    expect(await secondHandle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('a'),
    })

    await secondHandle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })
    const resumed = await secondHandle.readChanges(cursor)
    if (resumed.outcome !== 'ok')
      throw new Error('expected resumed history')
    expect(resumed.records.map(record => record.sequence)).toEqual([2])
  })
})
