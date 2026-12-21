import { createStorageHost } from '@proj-airi/storage-sdk'
import { createMemoryBackend } from '@proj-airi/storage-sdk/testing'
import { describe, expect, it } from 'vitest'

import { createStorageHandleRegistry } from './registry'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function createRegistry(offers: Parameters<typeof createStorageHandleRegistry>[0]['offers'], backend = createMemoryBackend()) {
  const host = createStorageHost({
    backends: { memory: backend },
  })
  const notifications: Array<{ windowId: string, handleId: string }> = []
  let sequence = 0
  const registry = createStorageHandleRegistry({
    host,
    backend: 'memory',
    offers,
    notify: (windowId, handleId) => notifications.push({ windowId, handleId }),
    createHandleId: () => `handle-${++sequence}`,
  })
  return {
    backend,
    host,
    notifications,
    registry,
  }
}

describe('storage handle registry', () => {
  it('grants only offered namespaces and uses, and keeps handles private to their window', async () => {
    const { registry } = createRegistry([
      {
        namespaceId: 'lookup',
        uses: ['read'],
      },
      {
        namespaceId: 'shared',
        uses: ['read', 'change', 'observe'],
      },
    ])
    await registry.openNamespaces()

    expect(await registry.acquireHandle('w1', 'missing')).toEqual({ outcome: 'denied' })

    const lookup = await registry.acquireHandle('w1', 'lookup')
    expect(lookup.outcome).toBe('ok')
    if (lookup.outcome !== 'ok')
      throw new Error('expected a lookup handle')
    expect(await registry.read('w1', lookup.handleId, 'key')).toEqual({ outcome: 'not-found', reason: 'never-written' })
    expect(await registry.commit('w1', lookup.handleId, {
      puts: [
        {
          key: 'key',
          value: encoder.encode('no'),
        },
      ],
    }))
      .toEqual({ outcome: 'denied' })

    const first = await registry.acquireHandle('w1', 'shared')
    const second = await registry.acquireHandle('w2', 'shared')
    if (first.outcome !== 'ok' || second.outcome !== 'ok')
      throw new Error('expected shared handles')

    expect(await registry.commit('w1', first.handleId, {
      puts: [
        {
          key: 'key',
          value: encoder.encode('hello'),
        },
      ],
    }))
      .toMatchObject({ outcome: 'committed' })
    expect(await registry.read('w2', first.handleId, 'key')).toEqual({ outcome: 'denied' })
    expect(await registry.releaseHandle('w2', first.handleId)).toEqual({ outcome: 'denied' })

    const read = await registry.read('w2', second.handleId, 'key')
    expect(read).toMatchObject({
      outcome: 'found',
      revision: expect.any(String),
    })
    if (read.outcome === 'found')
      expect(decoder.decode(read.value)).toBe('hello')

    expect(await registry.releaseHandle('w1', first.handleId)).toEqual({ outcome: 'ok' })
    expect(await registry.read('w1', first.handleId, 'key')).toEqual({ outcome: 'denied' })
    expect(await registry.releaseHandle('w1', first.handleId)).toEqual({ outcome: 'denied' })

    registry.dropWindow('w2')
    expect(await registry.read('w2', second.handleId, 'key')).toEqual({ outcome: 'denied' })
  })

  it('notifies observing handles only, once per committed change and never a disposed window', async () => {
    const { notifications, registry } = createRegistry([
      {
        namespaceId: 'shared',
        uses: ['read', 'change', 'observe'],
      },
      {
        namespaceId: 'lookup',
        uses: ['read'],
      },
    ])
    await registry.openNamespaces()

    const first = await registry.acquireHandle('w1', 'shared')
    const second = await registry.acquireHandle('w2', 'shared')
    const readOnly = await registry.acquireHandle('w3', 'lookup')
    if (first.outcome !== 'ok' || second.outcome !== 'ok' || readOnly.outcome !== 'ok')
      throw new Error('expected issued handles')

    expect(await registry.commit('w1', first.handleId, {
      puts: [
        {
          key: 'key',
          value: encoder.encode('value'),
        },
      ],
    }))
      .toMatchObject({ outcome: 'committed' })

    expect(notifications).toEqual([
      { windowId: 'w1', handleId: first.handleId },
      { windowId: 'w2', handleId: second.handleId },
    ])

    notifications.length = 0
    registry.dropWindow('w1')
    expect(await registry.commit('w2', second.handleId, {
      puts: [
        {
          key: 'key',
          value: encoder.encode('next'),
        },
      ],
    }))
      .toMatchObject({ outcome: 'committed' })
    expect(notifications).toEqual([
      { windowId: 'w2', handleId: second.handleId },
    ])
  })

  it('opens and reopens a secure offered namespace with a key that never leaves main', async () => {
    const backend = createMemoryBackend()
    const secureKey = encoder.encode('a main-only secure key')
    const offers = [
      {
        namespaceId: 'secure',
        uses: ['read', 'change', 'observe'] as const,
        secureKey,
      },
    ]
    const first = createRegistry(offers, backend)
    await first.registry.openNamespaces()
    const handle = await first.registry.acquireHandle('w1', 'secure')
    if (handle.outcome !== 'ok')
      throw new Error('expected a secure handle')
    expect(await first.registry.commit('w1', handle.handleId, {
      puts: [
        {
          key: 'secret',
          value: encoder.encode('value'),
        },
      ],
    }))
      .toMatchObject({ outcome: 'committed' })
    first.registry.close()

    const reopened = createRegistry(offers, backend)
    await reopened.registry.openNamespaces()
    const next = await reopened.registry.acquireHandle('w2', 'secure')
    if (next.outcome !== 'ok')
      throw new Error('expected a secure handle after reopen')
    const read = await reopened.registry.read('w2', next.handleId, 'secret')
    expect(read).toMatchObject({ outcome: 'found' })
    if (read.outcome === 'found')
      expect(decoder.decode(read.value)).toBe('value')
  })
})
