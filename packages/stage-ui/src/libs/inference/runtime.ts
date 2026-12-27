/**
 * The application's half of the runtime seam.
 *
 * The reactive model-status store is this app's own state rather than plumbing.
 * Worker scripts used to be injected here too — 13 `?worker&url` imports keyed by
 * engine kind — and are gone: each engine spawns its own entry
 * (`new Worker(new URL('./worker.ts', import.meta.url))`), so this file no longer
 * knows a single engine name and no longer breaks when one is added. The native
 * model cache is injected by provider-local, which owns the Capacitor bridge.
 *
 * Side-effect module: `libs/inference/index.ts` imports it first, so the sinks
 * exist before any engine client runs.
 */

import { configureInferenceRuntime } from '@proj-airi/inference-sdk/runtime'

import { removeInferenceStatus, updateInferenceStatus } from '../../composables/use-inference-status'

configureInferenceRuntime({
  updateStatus: updateInferenceStatus,
  removeStatus: removeInferenceStatus,
})
