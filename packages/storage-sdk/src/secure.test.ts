import type { SnapshotResult, StorageHandle } from './types'

import { describe, expect, it, vi } from 'vitest'

import { StorageHostError, createStorageHost } from './host'
import { createMemoryBackend } from './testing/memory-backend'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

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

async function secureSetup(keyText = 'host-held secure key') {
  const memory = createMemoryBackend()
  const host = createStorageHost({
    backends: { memory },
  })
  const key = bytes(keyText)
  const { id } = await host.createNamespace({
    backend: 'memory',
    secure: { key },
  })
  const handle = host.issueHandle(id, ['read', 'change', 'observe'])
  return { memory, host, key, id, handle }
}

async function commit(handle: StorageHandle, key: string, value: string) {
  return handle.commit({
    puts: [
      {
        key,
        value: bytes(value),
      },
    ],
  })
}

describe('secure namespace protection', () => {
  it('protects names, values and change records before the backend sees them', async () => {
    const { memory, id, handle } = await secureSetup()
    const start = okSnapshot(await handle.snapshot()).cursor
    const committed = await commit(handle, 'health/preferences', 'very private payload')
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')

    expect(await handle.read('health/preferences')).toEqual({
      outcome: 'found',
      value: bytes('very private payload'),
      revision: committed.revisions['health/preferences'],
    })

    const state = memory.stateOf(id)
    if (!state)
      throw new Error('expected backend state')
    for (const [storedKey, record] of Object.entries(state.records)) {
      expect(storedKey).not.toContain('health/preferences')
      expect(rawContains(record.value, 'very private payload')).toBe(false)
    }
    for (const entry of state.history) {
      for (const recordEntry of entry.recordEntries) {
        expect(rawContains(recordEntry, 'health/preferences')).toBe(false)
        expect(rawContains(recordEntry, 'very private payload')).toBe(false)
      }
    }
    expect(rawContains(state, 'health/preferences')).toBe(false)
    expect(rawContains(state, 'very private payload')).toBe(false)

    const snapshot = okSnapshot(await handle.snapshot())
    expect(snapshot.entries).toEqual([
      {
        key: 'health/preferences',
        value: bytes('very private payload'),
        revision: committed.revisions['health/preferences'],
      },
    ])
    const changes = await handle.readChanges(start)
    if (changes.outcome !== 'ok')
      throw new Error('expected changes')
    expect(changes.records).toEqual([
      {
        sequence: 1,
        kind: 'change',
        entries: [
          {
            key: 'health/preferences',
            kind: 'put',
            revision: committed.revisions['health/preferences'],
          },
        ],
      },
    ])
    expect(await handle.list()).toMatchObject({
      outcome: 'ok',
      entries: [
        {
          key: 'health/preferences',
          value: bytes('very private payload'),
        },
      ],
    })
  })

  it('fails closed while the key is unavailable without reporting an empty namespace', async () => {
    const { memory, host, key, id, handle } = await secureSetup()
    await commit(handle, 'a', 'protected value')
    const cursor = okSnapshot(await handle.snapshot()).cursor
    const before = memory.stateOf(id)
    const listener = vi.fn()
    handle.subscribe(listener)

    host.lock(id)
    expect(await handle.read('a')).toEqual({ outcome: 'unavailable' })
    expect(await handle.list()).toEqual({ outcome: 'unavailable' })
    expect(await handle.snapshot()).toEqual({ outcome: 'unavailable' })
    expect(await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })).toEqual({ outcome: 'unavailable' })
    expect(await handle.clear()).toEqual({ outcome: 'unavailable' })
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'unavailable' })
    expect(await handle.limits()).toEqual({ outcome: 'unavailable' })
    expect(() => handle.subscribe(listener)).toThrow(StorageHostError)

    expect(await host.unlock(id, bytes('definitely the wrong key'))).toBe(false)
    expect(await handle.read('a')).toEqual({ outcome: 'unavailable' })
    expect(memory.stateOf(id)).toEqual(before)
    expect(listener).not.toHaveBeenCalled()

    expect(await host.unlock(id, key)).toBe(true)
    const after = await handle.read('a')
    expect(after).toMatchObject({
      outcome: 'found',
      value: bytes('protected value'),
    })
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'ok', records: [], cursor })
  })

  it('rejects a wrong key without corrupting the namespace or its revisions', async () => {
    const { host, key, id, handle } = await secureSetup()
    const committed = await commit(handle, 'a', 'value')
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')

    expect(await host.unlock(id, bytes('wrong key'))).toBe(false)
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('value'),
      revision: committed.revisions.a,
    })
    expect(await host.unlock(id, key)).toBe(true)
    expect(await handle.read('a')).toMatchObject({ outcome: 'found', revision: committed.revisions.a })
  })

  it('reports corruption instead of partial plaintext when protected bytes are altered', async () => {
    const { memory, id, handle } = await secureSetup()
    const start = okSnapshot(await handle.snapshot()).cursor
    const committed = await commit(handle, 'a', 'value')
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')

    const tamperedValue = memory.stateOf(id)
    if (!tamperedValue)
      throw new Error('expected backend state')
    const valueRecord = Object.values(tamperedValue.records)[0]
    valueRecord.value![0] ^= 0xFF
    memory.replaceState(id, tamperedValue)

    expect(await handle.read('a')).toEqual({ outcome: 'corrupt' })
    expect(await handle.list()).toEqual({ outcome: 'corrupt' })
    expect(await handle.snapshot()).toEqual({ outcome: 'corrupt' })
    expect(await handle.commit({
      puts: [
        {
          key: 'b',
          value: bytes('b'),
        },
      ],
    })).toMatchObject({ outcome: 'committed' })

    const tamperedHistory = memory.stateOf(id)
    if (!tamperedHistory)
      throw new Error('expected backend state')
    const firstEntry = tamperedHistory.history[0].recordEntries[0]
    firstEntry[0] ^= 0xFF
    memory.replaceState(id, tamperedHistory)
    expect(await handle.readChanges(start)).toEqual({ outcome: 'corrupt' })
  })

  it('clears a secure namespace and reports the original key names for the cleared records', async () => {
    const { memory, id, handle } = await secureSetup()
    const start = okSnapshot(await handle.snapshot()).cursor
    await commit(handle, 'alpha', 'one')
    await commit(handle, 'beta', 'two')

    const cleared = await handle.clear()
    if (cleared.outcome !== 'committed')
      throw new Error('expected committed clear')
    expect(Object.keys(cleared.revisions).sort()).toEqual(['alpha', 'beta'])
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 3, entries: [] })

    const state = memory.stateOf(id)
    if (!state)
      throw new Error('expected backend state')
    expect(Object.keys(state.records)).not.toContain('alpha')
    expect(rawContains(state, 'alpha')).toBe(false)
    const changes = await handle.readChanges(start)
    if (changes.outcome !== 'ok')
      throw new Error('expected changes')
    expect(changes.records.map(record => record.kind)).toEqual(['change', 'change', 'clear'])
  })
})

describe('secure key changes, promotion and movement', () => {
  it('changes the key without changing values, revisions, sequence or history', async () => {
    const { memory, host, id, handle } = await secureSetup('old key')
    const start = okSnapshot(await handle.snapshot()).cursor
    const first = await commit(handle, 'a', 'first')
    if (first.outcome !== 'committed')
      throw new Error('expected committed')
    const second = await handle.commit({
      puts: [
        {
          key: 'a',
          value: bytes('second'),
        },
      ],
    })
    if (second.outcome !== 'committed')
      throw new Error('expected committed')
    const snapshot = okSnapshot(await handle.snapshot())
    const stateBefore = memory.stateOf(id)

    const nextKey = bytes('replacement key')
    await host.changeKey(id, nextKey)

    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('second'),
      revision: second.revisions.a,
    })
    const after = okSnapshot(await handle.snapshot())
    expect(after.sequence).toBe(snapshot.sequence)
    expect(after.entries).toEqual(snapshot.entries)
    expect(await handle.readChanges(snapshot.cursor)).toEqual({ outcome: 'ok', records: [], cursor: snapshot.cursor })
    const history = await handle.readChanges(start)
    if (history.outcome !== 'ok')
      throw new Error('expected re-encrypted history')
    expect(history.records).toHaveLength(2)

    const stateAfter = memory.stateOf(id)
    expect(stateAfter?.sequence).toBe(stateBefore?.sequence)
    expect(stateAfter?.history.length).toBe(stateBefore?.history.length)
    expect(rawContains(stateAfter, 'second')).toBe(false)
    expect(await host.unlock(id, bytes('old key'))).toBe(false)
    expect(await handle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('second'),
    })
    expect(await host.unlock(id, nextKey)).toBe(true)
    expect(await handle.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('second'),
    })

    expect(await host.changeKey(id, nextKey).then(() => true)).toBe(true)
    await expect(host.changeKey(id, new Uint8Array())).rejects.toMatchObject({ code: 'invalid-key' })
  })

  it('promotes only after copying and verifying the protected state, then destroys the old namespace', async () => {
    const memory = createMemoryBackend()
    const host = createStorageHost({
      backends: { memory },
    })
    const { id: plainId } = await host.createNamespace({ backend: 'memory' })
    const plain = host.issueHandle(plainId, ['read', 'change', 'observe'])
    const first = await commit(plain, 'a', 'plain value')
    if (first.outcome !== 'committed')
      throw new Error('expected committed')
    const second = await plain.commit({
      puts: [
        {
          key: 'b',
          value: bytes('second'),
        },
      ],
    })
    if (second.outcome !== 'committed')
      throw new Error('expected committed')
    const deleted = await plain.commit({
      deletes: ['a'],
    })
    if (deleted.outcome !== 'committed')
      throw new Error('expected committed')
    const before = memory.stateOf(plainId)

    const key = bytes('promotion key')
    const promoted = await host.promoteNamespace(plainId, key)
    expect(promoted.id).not.toBe(plainId)
    expect(memory.stateOf(plainId)).toBeUndefined()
    expect(await plain.read('a')).toEqual({ outcome: 'denied' })
    expect(() => host.issueHandle(plainId, ['read'])).toThrowError(StorageHostError)

    const secure = host.issueHandle(promoted.id, ['read', 'change', 'observe'])
    expect(await secure.read('a')).toEqual({
      outcome: 'not-found',
      reason: 'deleted',
      revision: deleted.revisions.a,
    })
    const protectedState = memory.stateOf(promoted.id)
    expect(protectedState?.sequence).toBe(before?.sequence)
    expect(protectedState?.history.length).toBe(before?.history.length)
    expect(rawContains(protectedState, 'plain value')).toBe(false)
    expect(rawContains(protectedState, 'promotion key')).toBe(false)

    expect(await host.unlock(promoted.id, key)).toBe(true)
    expect(await secure.read('b')).toEqual({
      outcome: 'found',
      value: bytes('second'),
      revision: second.revisions.b,
    })
    expect(await secure.read('a')).toEqual({
      outcome: 'not-found',
      reason: 'deleted',
      revision: deleted.revisions.a,
    })
    expect(await secure.list()).toMatchObject({
      outcome: 'ok',
      sequence: before?.sequence,
      entries: [
        { key: 'b' },
      ],
    })
    await expect(host.promoteNamespace(promoted.id, key)).rejects.toMatchObject({ code: 'namespace-secure' })
  })

  it('reopens a secure namespace locked and restores access only with the same key', async () => {
    const memory = createMemoryBackend()
    const firstHost = createStorageHost({
      backends: { memory },
    })
    const key = bytes('restored key')
    const { id } = await firstHost.createNamespace({
      backend: 'memory',
      secure: { key },
    })
    const firstHandle = firstHost.issueHandle(id, ['read', 'change'])
    await commit(firstHandle, 'a', 'persisted')

    const secondHost = createStorageHost({
      backends: { memory },
    })
    await secondHost.openNamespace({ id, backend: 'memory' })
    const restored = secondHost.issueHandle(id, ['read'])
    expect(await restored.read('a')).toEqual({ outcome: 'unavailable' })
    expect(await secondHost.unlock(id, bytes('wrong'))).toBe(false)
    expect(await restored.read('a')).toEqual({ outcome: 'unavailable' })
    expect(await secondHost.unlock(id, key)).toBe(true)
    expect(await restored.read('a')).toMatchObject({
      outcome: 'found',
      value: bytes('persisted'),
    })
  })

  it('moves a secure namespace with only its protected representation and invalidates the old epoch', async () => {
    const source = createMemoryBackend()
    const target = createMemoryBackend()
    const host = createStorageHost({
      backends: { source, target },
    })
    const key = bytes('moving key')
    const { id } = await host.createNamespace({
      backend: 'source',
      secure: { key },
    })
    const handle = host.issueHandle(id, ['read', 'change', 'observe'])
    const committed = await commit(handle, 'a', 'private')
    if (committed.outcome !== 'committed')
      throw new Error('expected committed')
    const cursor = okSnapshot(await handle.snapshot()).cursor

    expect(await host.moveNamespace(id, 'target')).toEqual({ outcome: 'moved' })
    expect(source.stateOf(id)).toBeUndefined()
    const movedState = target.stateOf(id)
    expect(movedState).toBeDefined()
    expect(rawContains(movedState, 'private')).toBe(false)
    expect(Object.keys(movedState!.records)).not.toContain('a')
    expect(await handle.read('a')).toEqual({
      outcome: 'found',
      value: bytes('private'),
      revision: committed.revisions.a,
    })
    expect(await handle.readChanges(cursor)).toEqual({ outcome: 'history-unavailable' })
    const newCursor = okSnapshot(await handle.snapshot()).cursor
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
    expect(await handle.readChanges(newCursor)).toMatchObject({ outcome: 'ok' })
  })
})
