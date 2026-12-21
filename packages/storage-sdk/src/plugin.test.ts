import type { StorageHandoffInfo, StoragePlugin } from './plugin'
import type { StorageHandle } from './types'

import { describe, expect, it } from 'vitest'

import { createStorageHost } from './host'
import {
  createStorageSdkHook,
  defineStoragePlugin,
  storagePluginOf,
  STORAGE_PLUGIN_API,
} from './plugin'
import { createMemoryBackend } from './testing/memory-backend'

const info: StorageHandoffInfo = {
  address: 'ai.moeru.provider-test',
  id: 'ai.moeru.provider-test',
  name: 'provider-test',
}

async function createSecureHandle(): Promise<{ handle: StorageHandle, revoke: () => void }> {
  const host = createStorageHost({
    backends: {
      memory: createMemoryBackend(),
    },
  })
  const { id } = await host.createNamespace({
    backend: 'memory',
    secure: {
      key: new TextEncoder().encode('test-key'),
    },
  })
  const handle = host.issueHandle(id, ['read', 'change'])
  return {
    handle,
    revoke: () => host.revokeHandle(handle),
  }
}

describe('storage SDK plugin handover', () => {
  it('hands the host-issued handle to the exported storagePlugin and withdraws it on disable', async () => {
    const { handle, revoke } = await createSecureHandle()
    let received: StorageHandle | undefined
    let withdrawn = 0
    let disposed = 0

    const storagePlugin = defineStoragePlugin({
      id: 'provider-test',
      install: (granted) => {
        received = granted
        return () => {
          withdrawn += 1
        }
      },
    })
    const hook = createStorageSdkHook({
      grant: () => ({
        handle,
        dispose: () => {
          disposed += 1
          revoke()
        },
      }),
    })

    await hook.onHandoffInProcess({ storagePlugin }, info)
    expect(received).toBe(handle)

    const put = await handle.commit({
      puts: [
        {
          key: 'secret',
          value: new TextEncoder().encode('value'),
        },
      ],
    })
    expect(put.outcome).toBe('committed')
    expect((await handle.read('secret')).outcome).toBe('found')

    await hook.onDisable(info)
    expect(withdrawn).toBe(1)
    expect(disposed).toBe(1)
    expect(await handle.read('secret')).toEqual({ outcome: 'denied' })
  })

  it('rejects a missing or incompatible contribution without asking for a grant', async () => {
    const { handle } = await createSecureHandle()
    let grants = 0
    const hook = createStorageSdkHook({
      grant: () => {
        grants += 1
        return { handle }
      },
    })

    await expect(hook.onHandoffInProcess({ default: {} }, info)).rejects.toThrow(/exports no storagePlugin/)
    await expect(hook.onHandoffInProcess({
      storagePlugin: {
        apiVersion: STORAGE_PLUGIN_API + 1,
        id: 'future',
        install: () => {},
      },
    }, info)).rejects.toThrow(/is not supported/)
    expect(grants).toBe(0)
  })

  it('fails cleanly when the host grants no handle or install throws, releasing the grant', async () => {
    const { handle } = await createSecureHandle()
    const storagePlugin = defineStoragePlugin({
      id: 'provider-test',
      install: () => {},
    })
    const calls: number[] = []
    const hook = createStorageSdkHook({
      grant: () => {
        calls.push(1)
        return undefined
      },
    })
    await expect(hook.onHandoffInProcess({ storagePlugin }, info)).rejects.toThrow(/No secure storage handle/)

    let disposed = 0
    const throwingPlugin: StoragePlugin = defineStoragePlugin({
      id: 'provider-test',
      install: () => {
        throw new Error('install failed')
      },
    })
    const throwingHook = createStorageSdkHook({
      grant: () => ({
        handle,
        dispose: () => {
          disposed += 1
        },
      }),
    })
    await expect(throwingHook.onHandoffInProcess({ storagePlugin: throwingPlugin }, info)).rejects.toThrow('install failed')
    expect(disposed).toBe(1)
    expect(calls).toHaveLength(1)
  })

  it('finds a storage contribution through the module namespace or a direct plugin', () => {
    const plugin = defineStoragePlugin({
      id: 'provider-test',
      install: () => {},
    })
    expect(storagePluginOf({ storagePlugin: plugin })).toBe(plugin)
    expect(storagePluginOf({ default: plugin })).toBe(plugin)
    expect(storagePluginOf(plugin)).toBe(plugin)
    expect(storagePluginOf({ default: {} })).toBeNull()
  })
})
