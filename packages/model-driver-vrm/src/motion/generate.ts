/**
 * Motion generation, driver-side.
 *
 * Both routes speak `@proj-airi/inference-sdk` vocabulary and resolve their
 * provider from the SDK provider registry. Which providers exist, when they
 * were registered, and how their models reached the device is the host's
 * business — the driver only resolves an id and asks it for text. Online
 * providers arrive in the same registry (the xsai-wrapper design in
 * `docs/design-online-providers.md`) and will need no change here.
 *
 * - `generateProceduralMotion` asks a registered text engine (default
 *   `web-llm`, whose `modelId` + `messages` contract the request follows) for
 *   a VRMA spec; the validate/retry loop against the domain prompt and schema
 *   is motion knowledge, which is why it lives here, then compiles the spec.
 * - `generateFlowmdmMotion` resolves the `flowmdm` engine and reads the
 *   HumanML3D→VRMA export back out of the SDK plugin-service bag — the same
 *   seams engine plugins install into.
 */
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { InferenceProvider, MotionClip } from '@proj-airi/inference-sdk/provider-contract'
import type { WebLlmChatMessage, WebLlmGenerateRequest } from '@proj-airi/inference-sdk/providers/web-llm'

import type { VRMStore } from '../settings'
import type { VRMAMotionSpec } from '../vrma-builder'

import { errorMessageFrom } from '@moeru/std'
import { DEFAULT_FLOWMDM_STEPS } from '@proj-airi/inference-sdk/constants'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, resolveProvider } from '@proj-airi/inference-sdk/provider-contract'
import { requireProviderPluginService } from '@proj-airi/inference-sdk/provider-plugin'

import * as v from 'valibot'

import { readMotionSettings } from '../settings'
import { buildVRMA } from '../vrma-builder'
import { VRMA_SYSTEM_PROMPT, VRMAMotionSpecSchema } from '../vrma-schema'

export interface MotionArtifact {
  /** Compiled VRMA (glTF binary) bytes. */
  buffer: Uint8Array
  /** The spec's own name (procedural) or the prompt slug (flowmdm), for filenames. */
  name: string
}

/** The registry id of the SDK's messages-shaped text engine. */
export const LOCAL_TEXT_ENGINE_ID = 'web-llm'

interface FlowmdmGenerateRequest {
  prompt: string
  seqLen: number
  numSteps: number
}

type WebLlmProvider = InferenceProvider<'text', WebLlmGenerateRequest, string> & {
  loaded?: { model?: string } | null
}

type FlowmdmProvider = InferenceProvider<'motion', FlowmdmGenerateRequest, MotionClip>

export interface ProceduralMotionOptions {
  /**
   * Registry id of the text engine to ask. The request follows the SDK's
   * WebLLM contract — the registered engine whose input is a message
   * transcript. Other text writers (rwkv takes a prompt, needle a probe) are
   * mapped onto a transcript by the host's provider layer, not by this domain.
   */
  engineId?: string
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

export async function generateProceduralMotion(prompt: string, options: ProceduralMotionOptions = {}): Promise<MotionArtifact> {
  const maxAttempts = options.maxAttempts ?? 3
  const log = options.onLog ?? (() => {})
  const engineId = options.engineId ?? LOCAL_TEXT_ENGINE_ID

  // Resolved once, asked repeatedly: the transcript — including the engine's
  // own past failures — grows in place, so a stateless engine still sees them.
  let engine: WebLlmProvider
  try {
    engine = await resolveProvider(engineId) as WebLlmProvider
  }
  catch (error) {
    throw new Error(`No \`${engineId}\` provider is registered in the inference provider registry: ${errorMessageFrom(error) ?? (String(error))}`)
  }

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

  // The exporter is the plugin-installed `exportMotionToVRMA` service; the
  // driver addresses the same SDK plugin-service bag the host reads, and
  // knows nothing about which plugin installed it.
  const exportToVrma = requireProviderPluginService<
    (features: Float32Array, seqLen?: number, onLog?: (message: string) => void) => Uint8Array
  >('exportMotionToVRMA')

  const cleanName = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20) || 'flowmdm_motion'
  return {
    buffer: exportToVrma(clip.features, seqLen, log),
    name: cleanName,
  }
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
    })
  }
  return generateProceduralMotion(prompt, {
    maxAttempts: options.maxAttempts,
    onLog: options.onLog,
  })
}
