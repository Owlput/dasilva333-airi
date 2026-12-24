/**
 * Motion generation, driver-side.
 *
 * Both routes receive the host's InferenceApi through HostServices. They query
 * providers by declared capabilities and filter by the driver's allowed provider
 * name; registry ownership and model loading remain host business.
 *
 * - `generateProceduralMotion` asks the text provider for a VRMA spec, validates
 *   and retries against the domain prompt and schema, then compiles the spec.
 * - `generateFlowmdmMotion` queries the motion provider, invokes it, then calls
 *   the driver-owned pure `exportFlowMDMToVRMA` exporter.
 */
import type { InferenceApi } from '@proj-airi/inference-sdk/inference-api'
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { InferenceProvider, MotionClip } from '@proj-airi/inference-sdk/provider-contract'
import type { WebLlmChatMessage, WebLlmGenerateRequest } from '@proj-airi/inference-sdk/providers/web-llm'
import type { SdkLookup } from '@proj-airi/stage-renderer-sdk'

import type { VRMStore } from '../settings'
import type { VRMAMotionSpec } from '../vrma-builder'

import { errorMessageFrom } from '@moeru/std'
import { settle } from '@proj-airi/inference-sdk/consume'
import { INFERENCE_SDK_IDENTITY } from '@proj-airi/inference-sdk/inference-api'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract/profile'

import * as v from 'valibot'

import { readMotionSettings } from '../settings'
import { buildVRMA } from '../vrma-builder'
import { VRMA_SYSTEM_PROMPT, VRMAMotionSpecSchema } from '../vrma-schema'
import { exportFlowMDMToVRMA } from './flowmdm-vrma'

export { exportFlowMDMToVRMA } from './flowmdm-vrma'

export interface MotionArtifact {
  buffer: Uint8Array
  name: string
}

export const FLOWMDM_PROVIDER_ID = 'flowmdm'

export const INFERENCE_UNAVAILABLE_MESSAGE = 'The inference SDK is unavailable in this window.'

/**
 * Resolve the inference handle through the adapter-supplied SDK lookup. The
 * lookup is optional and may fail without breaking the rest of the driver.
 */
export function lookupInferenceApi(sdkLookup?: SdkLookup): InferenceApi | undefined {
  if (!sdkLookup)
    return undefined
  try {
    const api = sdkLookup.lookupSdk<InferenceApi>(INFERENCE_SDK_IDENTITY)
    return api && typeof api.findProviders === 'function' ? api : undefined
  }
  catch {
    return undefined
  }
}

function requireInferenceApi(sdkLookup?: SdkLookup): InferenceApi {
  const inference = lookupInferenceApi(sdkLookup)
  if (!inference)
    throw new Error(INFERENCE_UNAVAILABLE_MESSAGE)
  return inference
}

/** The registry id of the SDK's messages-shaped text engine. */
export const LOCAL_TEXT_ENGINE_ID = 'web-llm'

type WebLlmProvider = InferenceProvider<'text', WebLlmGenerateRequest, string> & {
  loaded?: { model?: string } | null
}

export interface ProceduralMotionOptions {
  /** Adapter-provided platform lookup used to resolve the inference SDK handle. */
  sdkLookup?: SdkLookup
  /** Validation-retry budget, mirroring the app's structured-output loop. */
  maxAttempts?: number
  onLog?: (message: string) => void
}

/** A model wraps JSON in prose or fences often enough that the parser must not assume otherwise. */
function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?([\s\S]*?)```/i)
  if (fenced)
    return fenced[1].trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  return start >= 0 && end > start
    ? text.slice(start, end + 1)
    : text.trim()
}

export async function generateProceduralMotion(prompt: string, options: ProceduralMotionOptions): Promise<MotionArtifact> {
  const maxAttempts = options.maxAttempts ?? 3
  const log = options.onLog ?? (() => {})
  const engineId = LOCAL_TEXT_ENGINE_ID

  // Resolved once, asked repeatedly: the transcript — including the engine's
  // own past failures — grows in place, so a stateless engine still sees them.
  const inference = requireInferenceApi(options.sdkLookup)
  const candidates = await inference.findProviders({
    kind: 'generate',
    reads: ['text'],
    writes: 'text',
    shape: 'streaming',
    statefulness: 'stateless',
  })
  const engine = candidates.find(candidate => candidate.manifest.id === engineId) as WebLlmProvider | undefined
  if (!engine)
    throw new Error(`No \`${engineId}\` provider satisfies text motion generation`)

  // Which text model to ask is the provider's own state: WebLLM's provider keeps
  // the model it has resident (`loaded`). The driver never reads host settings
  // for a model id; a provider that has not loaded one yet is simply an error.
  const resident = engine.loaded?.model
  if (!resident)
    throw new Error(`The \`${engineId}\` provider has no model loaded yet; load a model into it before generating motion.`)

  const messages: WebLlmChatMessage[] = [
    { role: 'system', content: VRMA_SYSTEM_PROMPT },
    { role: 'user', content: `Create a motion animation for: ${prompt}` },
  ]

  let lastFailure = 'no attempt produced text'
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    log(`Querying ${engineId} engine for motion specification (attempt ${attempt}/${maxAttempts})...`)
    const request: WebLlmGenerateRequest = { modelId: resident, messages }
    // WebLLM's done item carries the whole answer (its `fromText` adapter
    // accumulates the deltas), so `settle` is the right reader for a spec.
    const content = await settle(engine.invoke(request, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

    let spec: VRMAMotionSpec | undefined
    let failure: string
    try {
      const parsed = v.parse(VRMAMotionSpecSchema, JSON.parse(extractJson(content)))
      spec = parsed
    }
    catch (error) {
      failure = errorMessageFrom(error) ?? (String(error))
    }

    if (spec) {
      log('Compiling motion spec to VRMA binary buffer...')
      return {
        buffer: new Uint8Array(buildVRMA(spec)),
        name: spec.name || 'motion',
      }
    }

    // The correction travels as transcript: assistant text capped (raw model
    // output can be huge), validator message kept (it names the exact field).
    lastFailure = failure!
    messages.push(
      {
        role: 'assistant',
        content: content.slice(0, 2_000),
      },
      { role: 'user', content: `That motion specification failed validation: ${lastFailure}\nReply with ONLY the corrected JSON object.` },
    )
  }

  throw new Error(`Motion spec generation failed after ${maxAttempts} attempts: ${lastFailure}`)
}

/** The provider's one call: a request in, the motion stream out. */
interface FlowmdmProvider extends InferenceProvider<'motion', { prompt: string, seqLen: number, numSteps: number }, MotionClip> {}

export interface FlowmdmMotionOptions {
  /** Adapter-provided platform lookup used to resolve the inference SDK handle. */
  sdkLookup?: SdkLookup
  seqLen?: number
  numSteps?: number
  onLog?: (message: string) => void
  onProgress?: (progress: ProgressPayload) => void
  signal?: AbortSignal
}

export async function generateFlowmdmMotion(prompt: string, options: FlowmdmMotionOptions): Promise<MotionArtifact> {
  const log = options.onLog ?? (() => {})
  const seqLen = options.seqLen ?? 60
  const inference = requireInferenceApi(options.sdkLookup)
  const candidates = await inference.findProviders({
    kind: 'generate',
    reads: ['text'],
    writes: 'motion',
    shape: 'progressive',
    statefulness: 'stateless',
  })
  const provider = candidates.find(candidate => candidate.manifest.id === FLOWMDM_PROVIDER_ID) as FlowmdmProvider | undefined
  if (!provider)
    throw new Error(`No \`${FLOWMDM_PROVIDER_ID}\` provider satisfies motion generation`)

  const clip = await settle(provider.invoke(
    { prompt, seqLen, numSteps: options.numSteps ?? 50 },
    { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: options.signal, onProgress: options.onProgress },
  ))
  const cleanName = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || 'flowmdm_motion'
  return { buffer: exportFlowMDMToVRMA(clip.features, seqLen, log), name: cleanName }
}

export interface MotionGenerationOptions {
  /**
   * The driver's own host services: the caller hands the driver its context so
   * that it reads its `settings.motion` record — the host never picks an engine.
   */
  store: VRMStore
  onLog?: (message: string) => void
  onProgress?: (progress: ProgressPayload) => void
  signal?: AbortSignal
  /** Procedural validation-retry budget. */
  maxAttempts?: number
  /** FlowMDM knobs. */
  seqLen?: number
  numSteps?: number
  /** Adapter-provided platform lookup used to resolve the inference SDK handle. */
  sdkLookup?: SdkLookup
}

/**
 * The app-facing generation entry: read this driver's own engine choice and
 * route to the engine. A provider that is not registered or has no model loaded
 * is reported as an error, not arranged for.
 */
export async function generateMotion(prompt: string, options: MotionGenerationOptions): Promise<MotionArtifact> {
  const { engine } = await readMotionSettings(options.store)
  if (engine === 'flowmdm') {
    return generateFlowmdmMotion(prompt, {
      seqLen: options.seqLen,
      numSteps: options.numSteps,
      onLog: options.onLog,
      onProgress: options.onProgress,
      signal: options.signal,
      sdkLookup: options.sdkLookup,
    })
  }
  return generateProceduralMotion(prompt, {
    maxAttempts: options.maxAttempts,
    onLog: options.onLog,
    sdkLookup: options.sdkLookup,
  })
}
