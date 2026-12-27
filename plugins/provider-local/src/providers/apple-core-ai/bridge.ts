/**
 * The Apple Core AI bridge seam.
 *
 * Apple Core AI does not run in a worker: it is a Capacitor Swift plugin reached
 * over the native bridge. `provider-local` now owns both sides of that bridge —
 * the `NativeAI` wrapper and this interface — so it wires the bridge itself during
 * the plugin install. `isAvailableBy` answers `false` and the engine refuses to
 * activate until the bridge is installed on an Apple-native target.
 */

import type { DownloadProgressEvent, TokenStreamEvent } from './native-ai/definitions'

/** One streamed token from the native plugin. */
export type AppleCoreAITokenStreamEvent = TokenStreamEvent

/** One native download/compile progress tick. */
export type AppleCoreAIDownloadProgress = DownloadProgressEvent

/** What the engine needs from the platform bridge, and nothing more. */
export interface AppleCoreAIBridge {
  isNative: () => boolean
  isModelCached: (modelId: string) => Promise<boolean>
  ensureModelReady: (
    options: { modelId: string, computeUnits?: 'all' | 'cpuAndGPU' | 'cpuOnly' },
    onProgress?: (event: DownloadProgressEvent) => void,
  ) => Promise<unknown>
  generateStream: (
    options: {
      requestId: string
      modelId: string
      prompt?: string
      messages?: Array<{ role: string, content: string }>
      temperature?: number
      topP?: number
      maxTokens?: number
    },
    onToken: (event: TokenStreamEvent) => void,
  ) => Promise<{ stop: () => Promise<void> }>
  unloadModel?: () => Promise<{ success: boolean }>
}

let bridge: AppleCoreAIBridge | null = null

/** Install the bridge. Provider-local's plugin calls this with `NativeAI` on an Apple target. */
export function configureAppleCoreAIBridge(next: AppleCoreAIBridge | null): void {
  bridge = next
}

/** The installed bridge, or `null` when the host has not installed one. */
export function getAppleCoreAIBridge(): AppleCoreAIBridge | null {
  return bridge
}

/** The bridge, or a failure that names what the host forgot to do. */
export function requireAppleCoreAIBridge(): AppleCoreAIBridge {
  if (!bridge) {
    throw new Error(
      '[apple-core-ai] No native bridge is configured. provider-local must install the bridge '
      + 'from NativeAI on an Apple-native target before this provider is used.',
    )
  }
  return bridge
}
