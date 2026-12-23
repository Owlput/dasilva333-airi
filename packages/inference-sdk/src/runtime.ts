/**
 * Host-injected inference runtime.
 *
 * The SDK owns the machinery of on-device inference — contract, GPU gate, VRAM
 * ledger, worker host, provider adapters — but there are two things it structurally
 * cannot own, because they belong to the application:
 *
 * 1. **UI state.** Model status lives in the app's reactive store (and in the
 *    app's own persistence/settings UI). The SDK defines the shape (`./status`)
 *    and calls the app's sink.
 * 2. **The native bridge.** Listing/deleting models held by a platform plugin
 *    (Capacitor `NativeAI` in AIRI) is an app capability. The app exposes it as
 *    a {@link NativeModelCache}.
 *
 * A third thing the SDK used to own here is gone on purpose: the **worker
 * script**. A provider spawns its own entry (`new Worker(new URL('./worker.ts',
 * import.meta.url), { type: 'module' })`), so neither the app nor this package
 * maps a provider kind to a URL — see `./provider-host` for the seam that binds the
 * resulting worker to a contract. What remains below is state, not plumbing.
 *
 * The app configures these once, at import time of its own runtime module,
 * before any adapter runs. Module-level mutable state is intentional here (the
 * same pattern `coordinator.ts` uses for the process-wide GPU singletons).
 */

import type { InferenceModelStatus } from './status'

/**
 * Models cached by a platform-native plugin (outside the browser's Cache
 * Storage / OPFS), e.g. Capacitor `NativeAI` on Apple platforms.
 *
 * The SDK's cache utilities reach this through {@link getNativeModelCache};
 * when it is not configured they behave as if the native cache were empty, so
 * a browser-only host needs no stub.
 */
export interface NativeModelCache {
  list: () => Promise<{ models: Array<{ modelId: string, filePath?: string }>, totalSizeBytes: number }>
  delete: (modelId: string) => Promise<unknown>
}

/** Everything the host application injects into the SDK. */
export interface InferenceRuntimeConfig {
  /** Receive status patches for one model; the host owns the reactive store. */
  updateStatus?: (modelId: string, patch: Partial<Omit<InferenceModelStatus, 'modelId'>>) => void
  /** Forget one model's status (unload/terminate); the host owns the store. */
  removeStatus?: (modelId: string) => void
  /** Bridge to the platform-native model cache, when the host has one. */
  nativeModelCache?: NativeModelCache
}

let runtimeConfig: InferenceRuntimeConfig = {}

/**
 * Configure the injection points. Call once, from the host's own runtime
 * module, before importing/using any adapter.
 *
 * Later calls patch the current configuration rather than replacing it, so a
 * host can add (say) a native cache without re-declaring its status sink.
 */
export function configureInferenceRuntime(config: InferenceRuntimeConfig): void {
  runtimeConfig = {
    ...runtimeConfig,
    ...config,
  }
}

/** Push a status patch into the host's store. No-op when unconfigured. */
export function updateInferenceStatus(
  modelId: string,
  patch: Partial<Omit<InferenceModelStatus, 'modelId'>>,
): void {
  runtimeConfig.updateStatus?.(modelId, patch)
}

/** Drop one model's status from the host's store. No-op when unconfigured. */
export function removeInferenceStatus(modelId: string): void {
  runtimeConfig.removeStatus?.(modelId)
}

/** The host's native model cache bridge, or `null` when it has none. */
export function getNativeModelCache(): NativeModelCache | null {
  return runtimeConfig.nativeModelCache ?? null
}
