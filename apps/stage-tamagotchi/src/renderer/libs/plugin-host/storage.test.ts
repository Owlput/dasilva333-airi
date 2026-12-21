import type { BundledPluginEntry, Logger } from '@proj-airi/plugin-sdk/plugin-host'
import type { InferenceHost } from '@proj-airi/stage-ui/libs/inference'
import type { StorageHandle } from '@proj-airi/storage-sdk/types'

import { createProviderPluginRegistry, resetProviderPluginServices } from '@proj-airi/inference-sdk/provider-plugin'
import { createProvidersSdkHook } from '@proj-airi/inference-sdk/provider-sdk-hook'
import { bundledManifest, createBundledSource, createPlatform, SdkStatus } from '@proj-airi/plugin-sdk/plugin-host'
import { createStorageHost } from '@proj-airi/storage-sdk'
import { createStorageSdkHook } from '@proj-airi/storage-sdk/plugin'
import { createMemoryBackend } from '@proj-airi/storage-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'

import { configureProviderLocalSecureStorage, getProviderLocalSecureStorage } from '../../../../../../plugins/provider-local/src/runtime'
import { configureProviderOnline, getProviderOnlineRuntime } from '../../../../../../plugins/provider-online/src/runtime'

const silent: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

const LOCAL_ADDRESS = 'ai.moeru.provider-local'
const ONLINE_ADDRESS = 'ai.moeru.provider-online'

function createProviderDestination() {
  const registry = createProviderPluginRegistry<{ id: string }>({ session: {} })
  const host = Object.assign(registry.host, {
    removeProvidersByOwner: registry.removeByOwner,
    ownerOf: registry.ownerOf,
    collisions: registry.collisions,
  }) as unknown as InferenceHost
  return {
    registry,
    providersHook: createProvidersSdkHook(host, silent),
  }
}

function providerRecords(): BundledPluginEntry[] {
  return [
    {
      manifest: bundledManifest({
        id: LOCAL_ADDRESS,
        name: 'provider-local',
        sdkKeys: ['providers', 'storage'],
      }),
      load: async () => await import('../../../../../../plugins/provider-local/src/plugin'),
    },
    {
      manifest: bundledManifest({
        id: ONLINE_ADDRESS,
        name: 'provider-online',
        sdkKeys: ['providers', 'storage'],
      }),
      load: async () => await import('../../../../../../plugins/provider-online/src/plugin'),
    },
  ]
}

describe('provider plugins request the storage SDK', () => {
  afterEach(() => {
    configureProviderOnline({ secureStorage: undefined })
    configureProviderLocalSecureStorage(undefined)
    resetProviderPluginServices()
  })

  it('keeps providers working when the platform has no storage hook (storage is Unfulfilled)', async () => {
    const { registry, providersHook } = createProviderDestination()
    const platform = createPlatform({ store: null, log: silent })
    platform.addSource(createBundledSource('test', providerRecords()))
    await platform.registerSdkHook('providers', providersHook)
    await platform.start()

    await platform.ensureLoaded(LOCAL_ADDRESS)
    await platform.ensureLoaded(ONLINE_ADDRESS)

    for (const address of [LOCAL_ADDRESS, ONLINE_ADDRESS]) {
      const record = platform.view().find(entry => entry.address === address)
      expect(record?.state).toBe('loaded')
      expect(record?.sdkStatuses.providers).toBe(SdkStatus.HandedOff)
      expect(record?.sdkStatuses.storage).toBe(SdkStatus.Unfulfilled)
    }
    expect(registry.providers().length).toBeGreaterThan(80)
    expect(getProviderOnlineRuntime().secureStorage).toBeUndefined()
    expect(getProviderLocalSecureStorage()).toBeUndefined()
  })

  it('hands the granted secure handles to both provider packages', async () => {
    const { registry, providersHook } = createProviderDestination()
    const storageHost = createStorageHost({
      backends: {
        memory: createMemoryBackend(),
      },
    })
    const { id: namespaceId } = await storageHost.createNamespace({
      backend: 'memory',
      secure: {
        key: new TextEncoder().encode('provider storage test key'),
      },
    })

    const granted = new Map<string, StorageHandle>()
    const storageHook = createStorageSdkHook({
      grant: (info) => {
        const handle = storageHost.issueHandle(namespaceId, ['read', 'change'])
        granted.set(info.address, handle)
        return {
          handle,
          dispose: () => storageHost.revokeHandle(handle),
        }
      },
    })

    const platform = createPlatform({ store: null, log: silent })
    platform.addSource(createBundledSource('test', providerRecords()))
    await platform.registerSdkHook('providers', providersHook)
    await platform.registerSdkHook('storage', storageHook)
    await platform.start()
    await platform.ensureLoaded(LOCAL_ADDRESS)
    await platform.ensureLoaded(ONLINE_ADDRESS)

    for (const address of [LOCAL_ADDRESS, ONLINE_ADDRESS]) {
      expect(platform.view().find(entry => entry.address === address)?.sdkStatuses.storage).toBe(SdkStatus.HandedOff)
    }
    expect(getProviderLocalSecureStorage()).toBe(granted.get(LOCAL_ADDRESS))
    expect(getProviderOnlineRuntime().secureStorage).toBe(granted.get(ONLINE_ADDRESS))
    expect(registry.providers().length).toBeGreaterThan(80)

    const onlineHandle = granted.get(ONLINE_ADDRESS)!
    expect(await onlineHandle.commit({
      puts: [
        {
          key: 'secret',
          value: new TextEncoder().encode('provider state'),
        },
      ],
    })).toMatchObject({ outcome: 'committed' })
    expect((await onlineHandle.read('secret')).outcome).toBe('found')

    await platform.disable(ONLINE_ADDRESS)
    expect(getProviderOnlineRuntime().secureStorage).toBeUndefined()
    expect(await onlineHandle.read('secret')).toEqual({ outcome: 'denied' })
    expect(getProviderLocalSecureStorage()).toBe(granted.get(LOCAL_ADDRESS))

    await platform.disable(LOCAL_ADDRESS)
    expect(getProviderLocalSecureStorage()).toBeUndefined()
  }, 30_000)

  it('contains a missing storage grant to the storage SDK status', async () => {
    const { registry, providersHook } = createProviderDestination()
    const storageHook = createStorageSdkHook({
      grant: () => undefined,
    })
    const platform = createPlatform({ store: null, log: silent })
    platform.addSource(createBundledSource('test', providerRecords()))
    await platform.registerSdkHook('providers', providersHook)
    await platform.registerSdkHook('storage', storageHook)
    await platform.start()
    await platform.ensureLoaded(ONLINE_ADDRESS)

    const record = platform.view().find(entry => entry.address === ONLINE_ADDRESS)
    expect(record?.state).toBe('loaded')
    expect(record?.sdkStatuses.providers).toBe(SdkStatus.HandedOff)
    expect(record?.sdkStatuses.storage).toBe(SdkStatus.Failed)
    expect(registry.providers().length).toBeGreaterThan(80)
    expect(getProviderOnlineRuntime().secureStorage).toBeUndefined()
  }, 30_000)
})
