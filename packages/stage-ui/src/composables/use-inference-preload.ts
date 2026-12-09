/**
 * Inference model preloading composable.
 *
 * Reads the user's provider configuration and preloads local inference
 * models (Kokoro TTS, RWKV chat) in the background after a delay.
 * Only preloads models whose providers are configured and added by the user.
 *
 * Which engine *can* be preloaded here is decided by the SDK's engine directory
 * (`findProviderManifests` + each manifest's `requirements`), not by a comment
 * about which backend an engine supports. Which engine the user *wants* is a
 * provider choice, so the ids below stay explicit.
 *
 * Call `triggerPreload()` once during app initialization (e.g. in App.vue
 * onMounted, after stores are initialized).
 */

import { getDefaultKokoroModel, KOKORO_MODELS } from '@proj-airi/inference-kokoro/models'
import { DEFAULT_WEB_RWKV_MODEL } from '@proj-airi/inference-sdk/constants'
import { getCachedWebGPUCapabilities } from '@proj-airi/stage-shared/webgpu'

import { findProviderManifests, getKokoroProvider, getWebRwkvProvider, probeDeviceCapabilities, unwrapContractResult } from '../libs/inference'
import { useProvidersStore } from '../stores/providers'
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
  return new Set(findProviderManifests({ capabilities: { webgpu } }).map(manifest => manifest.id))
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

    // Check if Kokoro TTS is configured
    if (providersStore.configuredProviders['kokoro-local'] && availableEngines.has('kokoro')) {
      const config = providersStore.getProviderConfig('kokoro-local')

      // Determine which model to preload
      const modelId = (config?.model as string) || getDefaultKokoroModel(getCachedWebGPUCapabilities())
      const modelDef = KOKORO_MODELS.find(m => m.id === modelId)

      if (modelDef) {
        tasks.push({
          modelId: `kokoro-${modelDef.id}`,
          loader: async (signal) => {
            const engine = await getKokoroProvider()
            unwrapContractResult(await engine.activate({ model: modelDef.id, signal }))
          },
        })
      }
    }

    // Check if RWKV (local, WebGPU) is configured. Its manifest requires WebGPU
    // (`requirements: { webgpu: true, opfs: true }`) and it has no WASM/CPU
    // fallback, so the capability gate above drops it where WebGPU is
    // unavailable rather than spawning a worker that can only fail. Preloading
    // here loads the model outside any chat request — so it completes, populates
    // the OPFS weight cache, and reaches `ready` before the first message instead
    // of loading lazily mid-request.
    if (providersStore.configuredProviders['web-rwkv'] && availableEngines.has('web-rwkv')) {
      const config = providersStore.getProviderConfig('web-rwkv')
      const modelUrl = (config?.model as string) || DEFAULT_WEB_RWKV_MODEL
      const vocab = (config?.vocab as string) || undefined

      tasks.push({
        modelId: `web-rwkv-${modelUrl}`,
        loader: async (signal) => {
          const engine = await getWebRwkvProvider()
          unwrapContractResult(await engine.activate({ model: modelUrl, vocab, signal }))
        },
      })
    }

    // NOTICE: Whisper preloading is intentionally omitted here.
    // Whisper's model (~800 MB) is too large to preload eagerly —
    // it should only be loaded when the user explicitly enables ASR.
    // If this changes in the future, add a similar block checking
    // for a configured 'whisper-local' provider.

    if (tasks.length > 0) {
      preload.schedulePreload(tasks)
    }
  }

  return {
    ...preload,
    triggerPreload,
  }
}
