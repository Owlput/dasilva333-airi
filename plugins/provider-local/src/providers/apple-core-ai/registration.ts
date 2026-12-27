/**
 * Apple Core AI's local-engine registration and native model cache.
 *
 * This is the only gate that decides whether Apple Core AI exists for this host.
 * On an Apple-native target it registers the engine manifest, installs the
 * provider-local-owned bridge, and hands the SDK its native model cache and cache
 * store. Everywhere else nothing is registered, so generic preload flows never
 * see an Apple provider.
 */

import type { ProviderRegistration } from '@proj-airi/inference-sdk/provider-contract'

import { registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createNativeStore } from '@proj-airi/inference-sdk/cache-stores'
import { registerProvider } from '@proj-airi/inference-sdk/provider-contract'
import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

import { configureAppleCoreAIBridge } from './bridge'
import { APPLE_CORE_AI_PROVIDER_MANIFEST, getAppleCoreAIProvider } from './engine'
import { NativeAI } from './native-ai'

const NATIVE_MODEL_MARKERS = ['coreml', 'Gemma-4-E2B', 'okayuji', 'aoiandroid'] as const

export const APPLE_CORE_AI_REGISTRATION: ProviderRegistration = {
  manifest: APPLE_CORE_AI_PROVIDER_MANIFEST,
  load: () => getAppleCoreAIProvider(),
}

/**
 * Register Apple Core AI when this host is Apple-native; a no-op everywhere else.
 * Returns whether the engine was registered.
 */
export function registerAppleCoreAI(): boolean {
  if (!NativeAI.isNative())
    return false

  configureAppleCoreAIBridge(NativeAI)
  registerProvider(APPLE_CORE_AI_REGISTRATION)
  configureInferenceRuntime({
    nativeModelCache: {
      list: () => NativeAI.listCachedModels(),
      delete: modelId => NativeAI.deleteCachedModel({ modelId }),
    },
  })
  registerModelStore(createNativeStore({ markers: NATIVE_MODEL_MARKERS }))
  return true
}
