/**
 * Preloads local inference models in the background after a delay, for providers the
 * user has configured. Call `triggerPreload()` once after stores are initialized.
 *
 * Whether an engine can be preloaded is decided by its manifest's `requirements` via
 * `findProviderManifests({ capabilities })`. Model ids and defaults come from the
 * provider store, not from an engine import.
 */

import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'

import { activateEngine, findProviderManifests, probeDeviceCapabilities } from '../libs/inference'
import { useProvidersStore } from '../stores/providers'
import { getProviderDefinition } from '../stores/providers/catalog'
import { providerDefaultModel } from '../stores/providers/derived'
import { useModelPreload } from './use-model-preload'

/**
 * The engines this device can run, decided by what each one declares.
 *
 * The probe is the SDK's, not a second `isWebGPUSupported()` call: the same result
 * the engine directory asks for is what the rest of the app caches, and delegating
 * is what keeps one answer per realm.
 *
 * Only `webgpu` is passed to the directory. It is the requirement that decides
 * whether preloading is worth attempting at all. WASM and OPFS are left unknown
 * rather than asserted, so an engine needing them is not filtered out — it fails
 * at load with its own message instead of vanishing from the list.
 */
async function availableEngineIds(): Promise<Set<string>> {
  const { webgpu } = await probeDeviceCapabilities()
  return new Set(findProviderManifests({
    capabilities: { webgpu },
  }).map(manifest => manifest.id))
}

export interface UseInferencePreloadOptions {
  /** Delay in ms before starting preloads (default: 3000) */
  delayMs?: number
}

export function useInferencePreload(options: UseInferencePreloadOptions = {}) {
  const { delayMs = 3000 } = options

  const preload = useModelPreload({ delayMs })

  /**
   * Check provider configuration and schedule preloads for any
   * configured local inference providers.
   *
   * Should be called once after app stores are initialized.
   */
  async function triggerPreload(): Promise<void> {
    // No separate probe here: `availableEngineIds` asks the SDK, which performs
    // the adapter round trip and caches it for `getCachedWebGPUCapabilities`
    // below.
    const providersStore = useProvidersStore()
    const availableEngines = await availableEngineIds()
    const tasks: { modelId: string, loader: (signal: AbortSignal) => Promise<void> }[] = []

    // Every configured provider that declares an on-device engine is worth warming, and
    // its own declaration says which engine and which checkpoint to load.
    for (const metadata of providersStore.allProvidersMetadata || []) {
      const definition = getProviderDefinition(metadata.id)
      if (!definition?.engine)
        continue
      if (!providersStore.configuredProviders[metadata.id])
        continue
      if (!availableEngines.has(definition.engine))
        continue

      const config = providersStore.getProviderConfig(metadata.id)

      // The definition owns the catalogue and the device-appropriate default;
      // the store is how the app reads both without importing the engine.
      await providersStore.fetchModelsForProvider(metadata.id)
      const models = providersStore.getModelsForProvider(metadata.id)
      const modelId = (config?.model as string)
        || providersStore.getDefaultModelForProvider(metadata.id)
        || providerDefaultModel(metadata.id, 'text-to-speech')
        || ''
      const modelDef = models.find(model => model.id === modelId)
      if (!modelDef)
        continue

      // Any other declared config variable travels with the load (a vocab path, say).
      const { model: _model, ...extraConfig } = (config ?? {}) as Record<string, unknown>

      tasks.push({
        modelId: `${definition.engine}-${modelDef.id}`,
        loader: async (signal) => {
          await activateEngine(definition.engine!, {
            profileId: DEFAULT_PROVIDER_PROFILE_ID,
            model: modelDef.id,
            ...extraConfig,
            signal,
          } as Parameters<typeof activateEngine>[1])
        },
      })
    }

    // NOTICE: Speech-to-text engines are intentionally not preloaded here. Their
    // weights are large enough that warming them eagerly costs more than the first
    // request it would save, so they load when the user enables transcription.

    if (tasks.length > 0) {
      preload.schedulePreload(tasks)
    }
  }

  return {
    ...preload,
    triggerPreload,
  }
}
