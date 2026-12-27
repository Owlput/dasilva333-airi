/**
 * Apple Core AI as an ordinary local inference engine.
 *
 * The Capacitor wrapper lives in `./native-ai`; this module adapts it to the
 * inference SDK's provider contract. Provider-local registers this engine next to
 * the other local engines, and `createAppleCoreAIChatProvider` drives it through
 * `activate` / `invoke`.
 */

import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type {
  ContractResult,
  GenerateEvent,
  GenerateManifest,
  InferenceProvider,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '@proj-airi/inference-sdk/provider-contract'

import type { AppleCoreAIDownloadProgress, AppleCoreAITokenStreamEvent } from './bridge'

import {
  createRequestId,
  InferenceAbortError,
} from '@proj-airi/inference-sdk/protocol'
import {
  DEFAULT_PROVIDER_PROFILE_ID,
  fromText,
  INFERENCE_PROVIDER_CONTRACT_VERSION,
  InferenceContractError,
  toContractFailure,
} from '@proj-airi/inference-sdk/provider-contract'

import { getAppleCoreAIBridge } from './bridge'

export const DEFAULT_APPLE_CORE_AI_MODEL = 'okayuji/Gemma-4-E2B-it-coreml-speculative'

export type AppleCoreAIComputeUnits = 'all' | 'cpuAndGPU' | 'cpuOnly'

export interface AppleCoreAIRequest {
  prompt: string
  model?: string
  maxTokens?: number
  temperature?: number
  topP?: number
  computeUnits?: AppleCoreAIComputeUnits
}

export interface AppleCoreAIActivationOptions extends ProviderActivationOptions {
  computeUnits?: AppleCoreAIComputeUnits
}

export type AppleCoreAIState = 'unavailable' | 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'

export interface AppleCoreAIProvider extends InferenceProvider<'text', AppleCoreAIRequest> {
  activate: (options?: AppleCoreAIActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  readonly state: AppleCoreAIState
  readonly loaded: { model: string } | null
}

export const APPLE_CORE_AI_PROVIDER_MANIFEST: GenerateManifest = {
  id: 'apple-core-ai',
  kind: 'generate',
  name: 'Apple Core AI',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'text',
  shape: 'streaming',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { worker: false },
}

function progressFrom(event: AppleCoreAIDownloadProgress): ProgressPayload {
  return {
    phase: event.isCompleted ? 'warmup' : event.percentage >= 99 ? 'compile' : 'download',
    percent: Number.isFinite(event.percentage) ? Math.min(100, Math.max(0, event.percentage)) : -1,
    loaded: event.bytesWritten,
    total: event.totalBytes,
    file: event.modelId,
  }
}

export function createAppleCoreAIProvider(): AppleCoreAIProvider {
  let state: AppleCoreAIState = getAppleCoreAIBridge()?.isNative() ? 'idle' : 'unavailable'
  let loaded: { model: string } | null = null
  let loadedComputeUnits: AppleCoreAIComputeUnits = 'all'

  async function activate(options?: AppleCoreAIActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    const bridge = getAppleCoreAIBridge()
    if (!bridge?.isNative()) {
      loaded = null
      state = 'unavailable'
      return { ok: true, value: {} }
    }

    const modelId = options?.model?.trim() || DEFAULT_APPLE_CORE_AI_MODEL
    if (
      state === 'ready'
      && loaded?.model === modelId
      && (options?.computeUnits === undefined || options.computeUnits === loadedComputeUnits)
    ) {
      return { ok: true, value: { model: modelId } }
    }

    state = 'loading'
    try {
      if (options?.signal?.aborted)
        throw new InferenceAbortError()

      await bridge.ensureModelReady(
        { modelId, computeUnits: options?.computeUnits },
        event => options?.onProgress?.(progressFrom(event)),
      )

      if (options?.signal?.aborted)
        throw new InferenceAbortError()

      loadedComputeUnits = options?.computeUnits ?? 'all'
      loaded = { model: modelId }
      state = 'ready'
      return { ok: true, value: { model: modelId } }
    }
    catch (error) {
      state = 'error'
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function unload(): Promise<ContractResult<void>> {
    const bridge = getAppleCoreAIBridge()
    try {
      await bridge?.unloadModel?.()
      loaded = null
      loadedComputeUnits = 'all'
      state = 'idle'
      return { ok: true, value: undefined }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function* generate(
    input: AppleCoreAIRequest,
    options?: ProviderInvokeOptions,
  ): AsyncIterable<GenerateEvent<string>> {
    const bridge = getAppleCoreAIBridge()
    if (!bridge?.isNative()) {
      loaded = null
      state = 'unavailable'
      yield { type: 'result', value: '' }
      return
    }

    const modelId = input.model?.trim() || DEFAULT_APPLE_CORE_AI_MODEL
    const computeUnitsChanged = input.computeUnits !== undefined && input.computeUnits !== loadedComputeUnits
    if (loaded?.model !== modelId || (state !== 'ready' && state !== 'running') || computeUnitsChanged) {
      const activated = await activate({
        profileId: options?.profileId ?? DEFAULT_PROVIDER_PROFILE_ID,
        model: modelId,
        computeUnits: input.computeUnits,
        signal: options?.signal,
        onProgress: options?.onProgress,
      })
      if (!activated.ok) {
        yield { type: 'error', error: activated.error }
        return
      }
    }

    const requestId = createRequestId()
    const queue: AppleCoreAITokenStreamEvent[] = []
    let wake: (() => void) | null = null
    let handle: { stop: () => Promise<void> } | null = null
    let finished = false
    let aborted = false

    const notify = () => {
      const resume = wake
      wake = null
      resume?.()
    }
    const onAbort = () => {
      aborted = true
      notify()
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true })
    state = 'running'

    try {
      handle = await bridge.generateStream(
        {
          requestId,
          modelId,
          prompt: input.prompt,
          maxTokens: input.maxTokens,
          temperature: input.temperature,
          topP: input.topP,
        },
        (event) => {
          queue.push(event)
          notify()
        },
      )

      let fullText = ''
      while (true) {
        if (aborted || options?.signal?.aborted)
          throw new InferenceAbortError()

        const event = queue.shift()
        if (!event) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          continue
        }

        if (event.error)
          throw new Error(event.error)

        if (event.token) {
          fullText += event.token
          yield { type: 'delta', text: event.token }
        }

        if (event.isFinished) {
          if (event.finishReason === 'error')
            throw new Error(event.error || 'Apple Core AI generation failed')
          finished = true
          state = 'ready'
          yield { type: 'result', value: fullText }
          return
        }
      }
    }
    catch (error) {
      state = 'ready'
      if (aborted || options?.signal?.aborted)
        throw new InferenceAbortError()
      throw new InferenceContractError(toContractFailure(error, 'inference'))
    }
    finally {
      options?.signal?.removeEventListener('abort', onAbort)
      if (handle && !finished)
        await handle.stop().catch(() => {})
      if (state === 'running')
        state = 'ready'
    }
  }

  return {
    manifest: APPLE_CORE_AI_PROVIDER_MANIFEST,
    activate,
    invoke: fromText(generate),
    unload,
    terminate: () => {
      loaded = null
      loadedComputeUnits = 'all'
      state = 'terminated'
      void getAppleCoreAIBridge()?.unloadModel?.().catch(() => {})
    },
    get state() {
      return state
    },
    get loaded() {
      return loaded
    },
  }
}

let provider: AppleCoreAIProvider | null = null

/** The one engine instance provider-local registers and the chat wrapper uses. */
export function getAppleCoreAIProvider(): AppleCoreAIProvider {
  return provider ??= createAppleCoreAIProvider()
}

/** Test seam: drop the memoized engine so a case gets a fresh lifecycle state. */
export function resetAppleCoreAIProvider(): void {
  provider = null
}
