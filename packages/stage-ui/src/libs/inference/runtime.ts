/**
 * The application's half of the runtime seam.
 *
 * Two things are injected here, and both are this app's own state rather than
 * plumbing: the reactive model-status store, and the Capacitor `NativeAI` bridge
 * that holds models outside the browser. Worker scripts used to be a third — 13
 * `?worker&url` imports keyed by engine kind — and are gone: each engine spawns
 * its own entry (`new Worker(new URL('./worker.ts', import.meta.url))`), so this
 * file no longer knows a single engine name and no longer breaks when one is
 * added.
 *
 * Side-effect module: `libs/inference/index.ts` imports it first, so the sinks
 * exist before any engine client runs.
 */

import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

import { removeInferenceStatus, updateInferenceStatus } from '../../composables/use-inference-status'
import { NativeAI } from '../native-ai'

configureInferenceRuntime({
  updateStatus: updateInferenceStatus,
  removeStatus: removeInferenceStatus,
  nativeModelCache: {
    list: () => NativeAI.listCachedModels(),
    delete: modelId => NativeAI.deleteCachedModel({ modelId }),
  },
})
