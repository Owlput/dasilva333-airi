import { getModelStore, unregisterModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { findProviderManifests, getProviderManifest, resetProviderRegistry } from '@proj-airi/inference-sdk/provider-contract'
import { configureInferenceRuntime, getNativeModelCache } from '@proj-airi/inference-sdk/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAppleCoreAIBridge } from './bridge'
import { providerAppleCoreAI } from './index'
import { NativeAI } from './native-ai'
import { registerAppleCoreAI } from './registration'

beforeEach(() => {
  resetProviderRegistry()
  unregisterModelStore('native')
  configureInferenceRuntime({ nativeModelCache: undefined })
  configureAppleCoreAIBridge(null)
})

afterEach(() => {
  resetProviderRegistry()
  unregisterModelStore('native')
  configureInferenceRuntime({ nativeModelCache: undefined })
  configureAppleCoreAIBridge(null)
  vi.restoreAllMocks()
})

describe('registerAppleCoreAI', () => {
  it('registers nothing on a non-Apple target', () => {
    vi.spyOn(NativeAI, 'isNative').mockReturnValue(false)

    expect(registerAppleCoreAI()).toBe(false)
    expect(findProviderManifests().some(manifest => manifest.id === 'apple-core-ai')).toBe(false)
    expect(getProviderManifest('apple-core-ai')).toBeUndefined()
    expect(providerAppleCoreAI.isAvailableBy?.()).toBe(false)
    expect(getNativeModelCache()).toBeNull()
    expect(getModelStore('native')).toBeNull()
  })

  it('installs the manifest, bridge, native cache adapter and cache store on Apple', async () => {
    vi.spyOn(NativeAI, 'isNative').mockReturnValue(true)
    const listCachedModels = vi.spyOn(NativeAI, 'listCachedModels')
      .mockResolvedValue({ models: [], totalSizeBytes: 0 })
    const deleteCachedModel = vi.spyOn(NativeAI, 'deleteCachedModel')
      .mockResolvedValue({ success: true })

    expect(registerAppleCoreAI()).toBe(true)
    expect(findProviderManifests().some(manifest => manifest.id === 'apple-core-ai')).toBe(true)
    expect(getProviderManifest('apple-core-ai')?.requirements.webgpu).not.toBe(true)
    expect(providerAppleCoreAI.isAvailableBy?.()).toBe(true)

    const cache = getNativeModelCache()
    expect(cache).not.toBeNull()
    await cache!.list()
    await cache!.delete('model-a')
    expect(listCachedModels).toHaveBeenCalledTimes(1)
    expect(deleteCachedModel).toHaveBeenCalledWith({ modelId: 'model-a' })

    expect(getModelStore('native')?.id).toBe('native')
    expect(getModelStore('native')?.owns('coreml-gemma')).toBe(true)
  })
})
