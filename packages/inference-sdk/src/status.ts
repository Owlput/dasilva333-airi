/**
 * Per-model lifecycle status, in the shape a UI wants to display it.
 *
 * The SDK cannot own this state: a status is reactive application state (Vue
 * refs in AIRI, something else in another host) that outlives any one adapter
 * and is rendered by components the SDK never sees. So this module only
 * defines the vocabulary — the host keeps the store and the adapters push
 * patches into it through `./runtime`.
 */

import type { ErrorPayload, ProgressPayload } from './protocol'

/** Lifecycle state of one on-device model as the UI wants to show it. */
export type InferenceModelState
  = | 'idle'
    | 'downloading'
    | 'compiling'
    | 'warming-up'
    | 'ready'
    | 'running'
    | 'error'

export interface InferenceModelStatus {
  /** Identifier the adapter reports (e.g. `'kokoro-q4f16'`, `MODEL_NAMES.WHISPER`). */
  modelId: string
  state: InferenceModelState
  /**
   * Download/compile/warmup/inference progress. This is the protocol payload
   * verbatim (`{ phase, percent, message? }` plus the optional
   * `file`/`loaded`/`total` download extras), so a worker progress chunk can be
   * forwarded without a mapping layer.
   */
  progress?: ProgressPayload
  /** Failure detail, carrying the protocol's classified error code. */
  error?: ErrorPayload
  /** Device the model actually runs on (post-fallback), or `'unknown'` before load. */
  device: 'webgpu' | 'wasm' | 'cpu' | 'unknown'
}
