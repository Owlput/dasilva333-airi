import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'

import { getWhisperProvider, unwrapContractResult } from '../../../../../libs/inference'

/**
 * V2 onboarding bridge: explicitly (re)load the in-browser Whisper model with a
 * live progress stream, decoupled from an actual transcription request.
 *
 * NOTICE: The registered transcription card (`whisper-local`)
 * routes to the singleton `getWhisperProvider()`. This helper lets the onboarding step trigger and verify
 * the weight-shard download + WASM/WebGPU compilation *in context* so Step 7's
 * "cached & verified" claim is actually true. `load()` is serialized by the
 * worker host, so repeat calls for the same model won't duplicate work.
 */
export async function ensureWhisperLoaded(
  options: {
    model: string
    signal?: AbortSignal
    force?: boolean
    onProgress?: (p: ProgressPayload) => void
  },
): Promise<void> {
  const engine = await getWhisperProvider()
  // Skip the download entirely if this exact model is already resident and not forcing reload.
  if (!options.force && engine.state === 'ready' && engine.loaded?.model === options.model)
    return
  unwrapContractResult(await engine.activate({
    model: options.model,
    signal: options.signal,
    force: options.force,
    onProgress: options.onProgress,
  }))
}

export type { ProgressPayload }
