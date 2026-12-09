/**
 * The harness's half of the runtime seam.
 *
 * A browser run needs what the app injects, minus the reactive store: a status
 * sink that prints, and a native cache that does not exist. It also registers the
 * model stores its assertions read — the SDK ships the implementations
 * (`@proj-airi/inference-sdk/cache-stores`), the names are this lane's, exactly as
 * they are the app's.
 *
 * Worker scripts are not here: each provider spawns its own entry.
 */

import type { InferenceModelStatus } from '@proj-airi/inference-sdk/status'

import { LAYA_CACHE_NAME } from '@proj-airi/inference-onnxruntime/laya/engine'
import { registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createCacheStorageStore } from '@proj-airi/inference-sdk/cache-stores'
import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

/** Load progress is the slowest thing in a cold run, so it is worth reading. */
function reportStatus(modelId: string, patch: Partial<Omit<InferenceModelStatus, 'modelId'>>): void {
  const percent = patch.progress?.percent
  const detail = typeof percent === 'number' ? ` ${Math.round(percent)}%` : ''
  console.info(`[inference-e2e] status ${modelId}: ${patch.state ?? 'update'}${detail}`)
}

configureInferenceRuntime({
  updateStatus: reportStatus,
  removeStatus: modelId => console.info(`[inference-e2e] status ${modelId}: removed`),
  // The suite has no Capacitor bridge; the native cache is the pocket host's
  // concern (a Swift plugin in `apps/stage-pocket/ios`), not the browser's.
  nativeModelCache: {
    list: async () => ({ models: [], totalSizeBytes: 0 }),
    delete: async () => undefined,
  },
})

// The three scopes a suite asserts on: needle's own cache, laya's, and the
// transformers scope that whisper's single-slot eviction writes to.
registerModelStore(createCacheStorageStore({
  id: 'transformers',
  cacheName: 'transformers-cache',
  owns: modelId => !modelId.includes('laya') && !modelId.includes('needle'),
}))
registerModelStore(createCacheStorageStore({
  id: 'laya',
  cacheName: LAYA_CACHE_NAME,
  owns: modelId => modelId.includes('laya'),
  wholeCache: true,
}))
registerModelStore(createCacheStorageStore({
  id: 'needle',
  cacheName: 'needle-cache',
  owns: modelId => modelId.includes('needle'),
  wholeCache: true,
}))
