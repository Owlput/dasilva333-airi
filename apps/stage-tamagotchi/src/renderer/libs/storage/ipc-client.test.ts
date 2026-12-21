import { createContext } from '@moeru/eventa/adapters/broadcast-channel'
import { createStorageHost } from '@proj-airi/storage-sdk'
import { createMemoryBackend } from '@proj-airi/storage-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'

import { registerStorageHandlers } from '../../../main/services/storage/handlers'
import { createStorageHandleRegistry } from '../../../main/services/storage/registry'
import { electronStorageHandleChanged } from '../../../shared/storage-eventa'
import { createRendererStorageClient } from './ipc-client'

const cleanup: Array<() => void> = []
let sequence = 0

afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse())
    dispose()
})

async function openBridge() {
  const name = `storage-client-${++sequence}-${crypto.randomUUID()}`
  const main = createContext(new BroadcastChannel(name), { closeOnDispose: true })
  const renderer = createContext(new BroadcastChannel(name), { closeOnDispose: true })
  cleanup.push(() => main.dispose(), () => renderer.dispose())

  const host = createStorageHost({
    backends: {
      memory: createMemoryBackend(),
    },
  })
  const registry = createStorageHandleRegistry({
    host,
    backend: 'memory',
    offers: [
      {
        namespaceId: 'shared',
        uses: ['read', 'change', 'observe'],
      },
    ],
    notify: (_windowId, handleId) => main.context.emit(electronStorageHandleChanged, { handleId }),
  })
  registerStorageHandlers({
    context: main.context,
    control: registry,
    resolveSender: () => ({ windowId: 'w1', tag: 1 }),
  })
  await registry.openNamespaces()
  cleanup.push(() => registry.close())
  return {
    client: createRendererStorageClient(renderer.context),
  }
}

describe('renderer storage IPC client', () => {
  it('performs the StorageHandle operations over typed invokes', async () => {
    const { client } = await openBridge()
    const acquired = await client.acquire('shared')
    expect(acquired.outcome).toBe('ok')
    if (acquired.outcome !== 'ok')
      throw new Error('expected an acquired handle')
    const handle = acquired.handle

    expect(await handle.read('greeting')).toEqual({ outcome: 'not-found', reason: 'never-written' })
    const initial = await handle.snapshot()
    if (initial.outcome !== 'ok')
      throw new Error('expected an initial snapshot')
    const value = new TextEncoder().encode('hello')
    expect(await handle.commit({
      puts: [
        { key: 'greeting', value },
      ],
    }))
      .toMatchObject({ outcome: 'committed' })
    const read = await handle.read('greeting')
    expect(read).toMatchObject({ outcome: 'found' })
    if (read.outcome === 'found')
      expect(new TextDecoder().decode(read.value)).toBe('hello')

    const snapshot = await handle.snapshot()
    expect(snapshot).toMatchObject({ outcome: 'ok', sequence: 1 })
    expect(await handle.list()).toMatchObject({ outcome: 'ok', sequence: 1 })
    expect(await handle.limits()).toEqual({
      outcome: 'ok',
      limits: {
        maxRecordBytes: null,
        maxChangeSetBytes: null,
        capacityBytes: null,
        available: true,
      },
    })

    if (snapshot.outcome !== 'ok')
      throw new Error('expected a snapshot')
    expect(await handle.readChanges(initial.cursor)).toMatchObject({
      outcome: 'ok',
      records: [
        { sequence: 1, kind: 'change' },
      ],
    })
    expect(await handle.clear()).toMatchObject({ outcome: 'committed', sequence: 2 })
    expect(await handle.read('greeting')).toEqual({
      outcome: 'not-found',
      reason: 'deleted',
      revision: expect.any(String),
    })
  })

  it('publishes notifications only to subscribed handles and stops after release', async () => {
    const { client } = await openBridge()
    const acquired = await client.acquire('shared')
    if (acquired.outcome !== 'ok')
      throw new Error('expected an acquired handle')
    const handle = acquired.handle

    const notified = new Promise<void>((resolve) => {
      handle.subscribe(resolve)
    })
    await handle.commit({
      puts: [
        {
          key: 'key',
          value: new Uint8Array([1]),
        },
      ],
    })
    await notified

    expect(await handle.release()).toBe(true)
    expect(await handle.release()).toBe(true)
    expect(await handle.read('key')).toEqual({ outcome: 'denied' })
    expect(await client.acquire('missing')).toEqual({ outcome: 'denied' })
  })
})
