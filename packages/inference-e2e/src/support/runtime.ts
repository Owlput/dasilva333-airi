/**
 * The harness's half of the runtime seam: a status sink that prints, a native cache that
 * does not exist, and the model stores this lane's assertions read. Each provider spawns
 * its own worker entry, so no worker script lives here.
 */

import type { InferenceModelStatus } from '@proj-airi/inference-sdk/status'

import { LAYA_CACHE_NAME } from '@proj-airi/inference-onnxruntime/laya/store'
import { registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createCacheStorageStore } from '@proj-airi/inference-sdk/cache-stores'
import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

/** Print load progress to the console; it is the slowest part of a cold run. */
function reportStatus(modelId: string, patch: Partial<Omit<InferenceModelStatus, 'modelId'>>): void {
  const percent = patch.progress?.percent
  const detail = typeof percent === 'number'
    ? ` ${Math.round(percent)}%`
    : ''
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
