/**
 * The host-owned Apple Core AI bridge.
 *
 * Apple Core AI does not run in a worker: it is a Capacitor Swift plugin reached
 * over the native bridge, and the application already owns that bridge
 * (`NativeAI` in the app's `libs/native-ai`). An engine plugin cannot own it —
 * neither `plugins/inference-*` nor the inference SDK may import the app — so this
 * module is the seam the host fills, the same pattern the inference SDK uses for
 * its own native model cache (`configureInferenceRuntime({ nativeModelCache })`).
 *
 * NOTICE: the definition is inert until a host calls
 * {@link configureAppleCoreAIBridge}; `isAvailableBy` answers `false` and the
 * factory throws a message naming this function. The app wires it once where it
 * binds local inference, with its existing `NativeAI` object (which satisfies this
 * interface structurally), so there is one bridge and no second copy of the
 * plugin registration.
 */

/** One streamed token from the native plugin. Mirrors the plugin's `TokenStreamEvent`. */
export interface AppleCoreAITokenStreamEvent {
  requestId: string
  token: string
  isFinished: boolean
  finishReason?: 'stop' | 'length' | 'cancelled' | 'error'
  error?: string
}

/** One native download/compile progress tick. Mirrors the plugin's `DownloadProgressEvent`. */
export interface AppleCoreAIDownloadProgress {
  modelId: string
  bytesWritten: number
  totalBytes: number
  percentage: number
  isCompleted: boolean
  error?: string
}

/** What the provider needs from the platform bridge, and nothing more. */
export interface AppleCoreAIBridge {
  isNative: () => boolean
  isModelCached: (modelId: string) => Promise<boolean>
  ensureModelReady: (
    options: { modelId: string, computeUnits?: 'all' | 'cpuAndGPU' | 'cpuOnly' },
    onProgress?: (event: AppleCoreAIDownloadProgress) => void,
  ) => Promise<unknown>
  generateStream: (
    options: {
      requestId: string
      modelId: string
      prompt?: string
      messages?: Array<{ role: string, content: string }>
      maxTokens?: number
    },
    onToken: (event: AppleCoreAITokenStreamEvent) => void,
  ) => Promise<{ stop: () => Promise<void> }>
}

let bridge: AppleCoreAIBridge | null = null

/** Install the host's native bridge. Call once, before the provider is used. */
export function configureAppleCoreAIBridge(next: AppleCoreAIBridge | null): void {
  bridge = next
}

/** The host's native bridge, or `null` when the host has not installed one. */
export function getAppleCoreAIBridge(): AppleCoreAIBridge | null {
  return bridge
}

/** The bridge, or a failure that names what the host forgot to do. */
export function requireAppleCoreAIBridge(): AppleCoreAIBridge {
  if (!bridge) {
    throw new Error(
      '[apple-core-ai] No native bridge is configured. The app owns the Capacitor NativeAI plugin: '
      + 'call configureAppleCoreAIBridge(NativeAI) where it binds local inference (libs/inference/runtime.ts) '
      + 'before this provider is used.',
    )
  }
  return bridge
}
