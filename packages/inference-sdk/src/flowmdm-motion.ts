/**
 * Generate a motion clip through the registered FlowMDM inference provider.
 *
 * This is inference-provider orchestration, not a model-driver operation: the
 * provider receives text, the local plugin exports the motion clip as VRMA,
 * and a caller that wants to apply it hands the file to the VRM driver's own
 * motion surface.
 */
import type { ProgressPayload } from './protocol'
import type { InferenceProvider, MotionClip } from './provider-contract'

import { errorMessageFrom } from '@moeru/std'

import { DEFAULT_FLOWMDM_STEPS } from './constants'
import { settle } from './consume'
import { DEFAULT_PROVIDER_PROFILE_ID, resolveProvider } from './provider-contract'
import { requireProviderPluginService } from './provider-plugin'

interface FlowmdmGenerateRequest {
  prompt: string
  seqLen: number
  numSteps: number
}

type FlowmdmProvider = InferenceProvider<'motion', FlowmdmGenerateRequest, MotionClip>

export interface MotionArtifact {
  /** Compiled VRMA (glTF binary) bytes. */
  buffer: Uint8Array
  /** The spec's own name (procedural) or the prompt slug (flowmdm), for filenames. */
  name: string
}

/** The registry id the FlowMDM engine plugin installs under. */
export const FLOWMDM_PROVIDER_ID = 'flowmdm'

export interface FlowmdmMotionOptions {
  seqLen?: number
  /** DDIM steps; fewer is faster and coarser. Defaults to the pipeline's tuned count. */
  numSteps?: number
  onLog?: (message: string) => void
  onProgress?: (progress: ProgressPayload) => void
  signal?: AbortSignal
}

export async function generateFlowmdmMotion(prompt: string, options: FlowmdmMotionOptions = {}): Promise<MotionArtifact> {
  const log = options.onLog ?? (() => {})
  const seqLen = options.seqLen ?? 60

  let provider: FlowmdmProvider
  try {
    provider = await resolveProvider(FLOWMDM_PROVIDER_ID) as FlowmdmProvider
  }
  catch (error) {
    throw new Error(`No \`${FLOWMDM_PROVIDER_ID}\` provider is registered in the inference provider registry: ${errorMessageFrom(error) ?? (String(error))}`)
  }

  const clip = await settle(provider.invoke(
    { prompt, seqLen, numSteps: options.numSteps ?? DEFAULT_FLOWMDM_STEPS },
    { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: options.signal, onProgress: options.onProgress },
  ))

  // The exporter travels in the provider-plugin service bag, installed by the
  // local inference plugin. The caller does not know which plugin installed it.
  const exportToVrma = requireProviderPluginService<
    (features: Float32Array, seqLen?: number, onLog?: (message: string) => void) => Uint8Array
  >('exportMotionToVRMA')

  const cleanName = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || 'flowmdm_motion'
  return {
    buffer: exportToVrma(clip.features, seqLen, log),
    name: cleanName,
  }
}
