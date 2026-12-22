import type { StorageHandle } from '@proj-airi/storage-sdk'

import { createStorageHost } from '@proj-airi/storage-sdk'
import { createMemoryBackend } from '@proj-airi/storage-sdk/testing'
import { describe, expect, it } from 'vitest'

import { createPlatformInstance } from './index'

describe('host capability integration', () => {
  it('hands real storage handles to an SDK and withdraws one capability independently', async () => {
    const storage = createStorageHost({
      backends: {
        memory: createMemoryBackend(),
      },
    })
    const namespace = await storage.createNamespace({ backend: 'memory' })
    const primary = storage.issueHandle(namespace.id, ['read'])
    const secondary = storage.issueHandle(namespace.id, ['read'])
    let received: readonly unknown[] = []

    const platform = createPlatformInstance({
      platformId: 'platform-storage',
      instanceId: 'window',
      host: {
        supply: () => [
          {
            id: 'primary',
            value: primary,
            revoke: () => storage.revokeHandle(primary),
          },
          {
            id: 'secondary',
            value: secondary,
            revoke: () => storage.revokeHandle(secondary),
          },
        ],
      },
      sdks: [
        {
          identity: 'storage-reader',
          declaration: { service: 'storage-reader' },
          start(context) {
            received = context.capabilities
            return {}
          },
        },
      ],
    })

    await platform.start()
    expect(received[0]).toBe(primary)
    expect(received[1]).toBe(secondary)
    await expect(primary.snapshot()).resolves.toMatchObject({ outcome: 'ok' })
    await expect(secondary.snapshot()).resolves.toMatchObject({ outcome: 'ok' })

    await expect(platform.withdrawHostCapability('storage-reader', 'primary')).resolves.toEqual({
      outcome: 'withdrawn',
    })
    await expect(primary.snapshot()).resolves.toEqual({ outcome: 'denied' })
    await expect(secondary.snapshot()).resolves.toMatchObject({ outcome: 'ok' })
    expect(platform.state).toBe('Active')

    await expect(platform.stop()).resolves.toBe('stopped')
    await expect(secondary.snapshot()).resolves.toEqual({ outcome: 'denied' })
  })

  it('does not leak a revoked storage handle through a restarted SDK', async () => {
    const storage = createStorageHost({
      backends: {
        memory: createMemoryBackend(),
      },
    })
    const namespace = await storage.createNamespace({ backend: 'memory' })
    const supplied: StorageHandle[] = []
    const platform = createPlatformInstance({
      platformId: 'platform-storage',
      instanceId: 'window',
      host: {
        supply: () => {
          const handle = storage.issueHandle(namespace.id, ['read'])
          supplied.push(handle)
          return [
            {
              id: 'read',
              value: handle,
              revoke: () => storage.revokeHandle(handle),
            },
          ]
        },
      },
      sdks: [
        {
          identity: 'storage-reader',
          declaration: { service: 'storage-reader' },
          start: () => ({}),
        },
      ],
    })

    await platform.start()
    const originalHandle = supplied[0]
    if (!originalHandle)
      throw new Error('Expected the host to supply one storage handle.')
    await expect(platform.stopSdk('storage-reader')).resolves.toMatchObject({ state: 'Stopped' })
    await expect(originalHandle.snapshot()).resolves.toEqual({ outcome: 'denied' })

    await expect(platform.restartSdk('storage-reader')).resolves.toMatchObject({ state: 'Active' })
    const replacementHandle = supplied[1]
    if (!replacementHandle)
      throw new Error('Expected the restarted SDK to receive a new storage handle.')
    expect(replacementHandle).not.toBe(originalHandle)
    await expect(replacementHandle.snapshot()).resolves.toMatchObject({ outcome: 'ok' })
    await expect(originalHandle.snapshot()).resolves.toEqual({ outcome: 'denied' })
  })
})
