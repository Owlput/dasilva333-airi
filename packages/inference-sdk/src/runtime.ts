/**
 * Host-injected inference runtime.
 *
 * The SDK owns the machinery of on-device inference — contract, GPU gate, VRAM
 * ledger, worker host, engine adapters — but there are three things it
 * structurally cannot own, because they belong to the application:
 *
 * 1. **Worker scripts.** A `new Worker(new URL('./worker.ts', import.meta.url))`
 *    has to be written inside the bundler's project so Vite can discover and
 *    emit the chunk. The SDK ships adapters, not worker entry points; the app
 *    hands the SDK a factory instead.
 * 2. **UI state.** Model status lives in the app's reactive store (and in the
 *    app's own persistence/settings UI). The SDK defines the shape
 *    (`./status`) and calls the app's sink.
 * 3. **The native bridge.** Listing/deleting models held by a platform plugin
 *    (Capacitor `NativeAI` in AIRI) is an app capability. The app exposes it as
 *    a {@link NativeModelCache}.
 *
 * The app configures these once, at import time of its own runtime module,
 * before any adapter runs. Module-level mutable state is intentional here (the
 * same pattern `coordinator.ts` uses for the process-wide GPU singletons).
 */

import type { InferenceModelStatus } from './status'

/**
 * Every local engine the SDK ships an adapter for.
 *
 * The host maps each kind to the worker entry point it bundles; the SDK never
 * learns the URL, only the kind.
 */
export type InferenceEngineKind
  = | 'attention-guard'
    | 'background-removal'
    | 'blip'
    | 'kokoro'
    | 'laya'
    | 'moondream'
    | 'moss'
    | 'needle'
    | 'pocket-tts'
    | 'vad'
    | 'web-llm'
    | 'web-rwkv'
    | 'whisper'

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
  /** Create the worker for an engine kind. The host owns the actual script. */
  createWorker?: (kind: InferenceEngineKind) => Worker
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
 * host can add (say) a native cache without re-declaring its worker factory.
 */
export function configureInferenceRuntime(config: InferenceRuntimeConfig): void {
  runtimeConfig = { ...runtimeConfig, ...config }
}

/**
 * Create the worker for an engine kind via the host's factory.
 *
 * Throws when the host never configured a worker source: an adapter that
 * reaches this point was imported without the app's runtime module (or in a
 * context that has no workers at all), and failing loudly beats spawning
 * nothing and hanging on the first invoke.
 */
export function createEngineWorker(kind: InferenceEngineKind): Worker {
  const factory = runtimeConfig.createWorker
  if (!factory) {
    throw new Error(
      `[inference-sdk] No worker source configured for "${kind}". Call configureInferenceRuntime({ createWorker }) before loading a local engine.`,
    )
  }
  return factory(kind)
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
