/**
 * Local inference SDK.
 *
 * Everything an on-device inference provider needs on the main thread: the Eventa
 * wire contract, failure classification, the GPU arbitration gate, the VRAM
 * ledger, the worker residency host — and the provider contract that every
 * `plugins/inference-*` package implements.
 *
 * What this package does *not* own is the host application's side of the seam:
 * worker script URLs, reactive status state and the native model cache. Those
 * are injected once through {@link configureInferenceRuntime} (`./runtime`).
 */

export * from './cache-contract'
export * from './cache-registry'
export * from './cache-stores'
export * from './cache-utils'
export * from './chat'
export * from './constants'
export * from './consume'
export * from './contract'
export * from './coordinator'
export * from './gpu-executor'
export * from './gpu-resource-coordinator'
export * from './gpu-worker-host'
export * from './hardware'
export * from './inference-api'
export * from './inference-remote'
export * from './inference-provider-plugin'
export * from './inference-source-runs'
// `protocol` and `contract` both spell a `LoadModelRequest` (the legacy
// postMessage shape and the Eventa wire shape). The wire shape wins; the
// legacy one is reachable from the `./protocol` entry for the worker-side
// helpers that still speak it.
export {
  behaviorOf,
  classifyDeviceLossReason,
  classifyError,
  createRequestId,
  InferenceAbortError,
  InferenceTimeoutError,
  isRetryable,
  serializeWorkerError,
  throwIfAborted,
} from './protocol'
export type {
  DeviceLossReason,
  ErrorBehavior,
  ErrorPayload,
  InferenceErrorCode,
  ProgressPayload,
  ProgressPhase,
} from './protocol'
export * from './provider-contract'
export * from './provider-host'
export * from './providers/vad'
export * from './providers/web-llm'
export * from './runtime'
export * from './session'
export * from './status'
export * from './tool-schema'
