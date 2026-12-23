/**
 * WebLLM (`@mlc-ai/web-llm`) text provider: chat messages in, decoded deltas out.
 *
 * WebGPU-only — no WASM chat backend — so a device loss restarts the worker and retries on
 * WebGPU. Worker lifecycle, GPU slot and status sink are the host's (`createGpuWorkerHost`).
 */

import type {
  ContractResult,
  GenerateEvent,
  GenerateManifest,
  InferenceProvider,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '@proj-airi/inference-sdk/provider-contract'
import type { WebLlmGenerateRequest } from '@proj-airi/inference-sdk/providers/web-llm'

import { defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { getModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { consumeLoadStream, createIdleTimeout, signalWithTimeout, webLlmGenerateEvent, webLlmLoadEvent } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, InferenceTimeoutError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { DEFAULT_PROVIDER_PROFILE_ID, fromText, INFERENCE_PROVIDER_CONTRACT_VERSION, InferenceContractError, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/provider-contract'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'
import { Mutex } from 'async-mutex'

import { createSingleOwnerWebLlmProvider } from './channel'

/** The WebLLM cache size from the host's `web-llm` store; an unregistered store reads as empty. */
export async function getWebLlmCacheSize(): Promise<number> {
  try {
    return await getModelStore('web-llm')?.measure() ?? 0
  }
  catch {
    return 0
  }
}

export async function isWebLlmModelCached(modelId?: string): Promise<boolean> {
  try {
    return await getModelStore('web-llm')?.has(modelId ?? 'web-llm') ?? false
  }
  catch {
    return false
  }
}

export async function clearWebLlmCache(): Promise<void> {
  await getModelStore('web-llm')?.clear()
}

/**
 * What activation may select: a curated `model_id`, or a custom `modelUrl` with its `modelLib`.
 */
export interface WebLlmActivationOptions extends ProviderActivationOptions {
  /** Custom HF weights URL. Omit for curated `model` ids. */
  modelUrl?: string
  /** Custom `model_lib` WASM URL. Required when `modelUrl` is set. */
  modelLib?: string
  /** Estimated VRAM (MB) for the ledger; defaults to the coordinator's floor. */
  vramMB?: number
}

/** The load this provider settled on, after the worker accepted it. */
export interface WebLlmLoadedModel {
  /** The MLC `model_id` resident in the worker. */
  model: string
  /** Whether the weights came from a custom URL rather than the curated catalog. */
  custom: boolean
}

/** WebLLM as the app sees it: the contract members plus the resident model, phase and device losses. */
export interface WebLlmProvider extends InferenceProvider<'text', WebLlmGenerateRequest> {
  /** Load (or replace) the resident model. `model` is a catalog id or a custom id. */
  activate: (options?: WebLlmActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  /** The model this provider settled on, or null before the first successful activation. */
  readonly loaded: WebLlmLoadedModel | null
  /** Lifecycle phase; `busy` is reported as `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this provider (or its leader window). */
  readonly deviceLossCount: number
}

/**
 * What WebLLM declares: `streaming` (each delta stands), a curated but open catalog.
 */
export const WEB_LLM_PROVIDER_MANIFEST: GenerateManifest = {
  id: 'web-llm',
  kind: 'generate',
  name: 'WebLLM',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'text',
  shape: 'streaming',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { webgpu: true, worker: true },
}

const LOAD_TIMEOUT = TIMEOUTS.WEB_LLM_LOAD
const GENERATE_FIRST_CHUNK_TIMEOUT = TIMEOUTS.WEB_LLM_GENERATE_FIRST_CHUNK
const GENERATE_IDLE_TIMEOUT = TIMEOUTS.WEB_LLM_GENERATE_IDLE

/** Bind the Eventa invoke clients to a freshly created worker (both streaming). */
function createWebLlmRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, webLlmLoadEvent),
    generate: defineStreamInvoke(context, webLlmGenerateEvent),
  }
}

type WebLlmRpc = ReturnType<typeof createWebLlmRpc>

export function createWebLlmProvider(): WebLlmProvider {
  let loaded: WebLlmLoadedModel | null = null
  // The last successful activation, replayed by generate()'s load-on-demand
  // guard after a crash/restart left the worker bare. Kept whole (not just the
  // id) so a custom repo replays with the URLs it needs.
  let lastActivation: WebLlmActivationOptions | null = null

  const host = createGpuWorkerHost<WebLlmRpc>({
    modelId: MODEL_NAMES.WEB_LLM,
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createWebLlmRpc,
    onTerminate: () => {
      removeInferenceStatus(MODEL_NAMES.WEB_LLM)
      loaded = null
    },
  })

  /** The activation itself, throwing so `generate`'s rehydrate path can surface the failure. */
  async function activateOrThrow(options?: WebLlmActivationOptions): Promise<ProviderActivationReport> {
    const modelId = options?.model
    if (!modelId)
      throw new Error('web-llm activation needs a model id (curated `model_id` or a custom id with `modelUrl`)')

    const custom = !!options?.modelUrl

    return defaultPerfTracer.withMeasure('inference', 'web-llm-load-model', () => host.runExclusive(async () => {
      throwIfAborted(options?.signal)
      host.setPhase('loading')
      console.info('[web-llm] loading model', { modelId, custom })
      updateInferenceStatus(MODEL_NAMES.WEB_LLM, { state: 'downloading', device: 'webgpu' })

      const rpc = host.ensure()

      return host.runOnGpu(MODEL_NAMES.WEB_LLM, GPU_PRIORITY.LLM_LOAD, options?.signal, async ({ crashSignal }) => {
        throwIfAborted(options?.signal)

        const hfToken = typeof localStorage !== 'undefined'
          ? localStorage.getItem('settings/connection/hf-token') || undefined
          : undefined
        const stream = rpc.load(
          {
            device: 'webgpu',
            modelId,
            modelUrl: options?.modelUrl,
            modelLib: options?.modelLib,
            vramMB: options?.vramMB,
            hfToken,
          },
          {
            signal: AbortSignal.any([
              signalWithTimeout(options?.signal, LOAD_TIMEOUT),
              crashSignal,
            ]),
          },
        )

        await consumeLoadStream(stream, (progress) => {
          updateInferenceStatus(MODEL_NAMES.WEB_LLM, { progress })
          options?.onProgress?.(progress)
        }).catch((error) => {
          if (options?.signal?.aborted) {
            throw new InferenceAbortError(typeof options.signal.reason === 'string'
              ? options.signal.reason
              : undefined)
          }
          throw error
        })

        // Record the real resident VRAM for the loaded model so the coordinator's
        // pressure accounting is accurate (the catalog value, not the floor).
        const bytes = Math.round((options?.vramMB ?? (MODEL_VRAM_ESTIMATES[MODEL_NAMES.WEB_LLM] / 1024 / 1024)) * 1024 * 1024)
        host.allocate(MODEL_NAMES.WEB_LLM, bytes)
        loaded = { model: modelId, custom }
        lastActivation = { ...options, profileId: options?.profileId ?? DEFAULT_PROVIDER_PROFILE_ID, model: modelId }

        host.setPhase('ready')
        console.info('[web-llm] model loaded', { modelId })
        updateInferenceStatus(MODEL_NAMES.WEB_LLM, { state: 'ready', device: 'webgpu' })
        host.recordSuccess()

        return {
          model: modelId,
          details: { custom, vramMB: options?.vramMB },
        }
      })
    }), { custom })
  }

  async function activate(options?: WebLlmActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    try {
      return { ok: true, value: await activateOrThrow(options) }
    }
    catch (error) {
      // Cancellation is not a worker failure and must not trigger restart logic.
      if ((error as Error)?.name !== 'AbortError') {
        host.handleWorkerError(error instanceof Error
          ? error
          : new Error(String(error)))
      }
      return {
        ok: false,
        error: toContractFailure(error, 'load'),
      }
    }
  }

  function generate(
    request: WebLlmGenerateRequest,
    options?: ProviderInvokeOptions,
  ): AsyncIterable<GenerateEvent<string>> {
    // NOTICE: a stream, not a promise. The worker pushes decoded chunks as they
    // arrive, so the events are queued here and the consumer wakes on each.
    return streamFromProducer<string>(async (emit) => {
      throwIfAborted(options?.signal)

      // Load-on-demand recovery: a crash/restart respawns a bare worker ('idle').
      // Replay the last activation before generating — and reload when the request
      // targets another model than the resident one (the worker owns one provider =
      // one model at a time). Done before runExclusive, which activate also takes.
      if (lastActivation && (host.phase === 'idle' || loaded?.model !== request.modelId)) {
        const activated = await activate({ ...lastActivation, signal: options?.signal })
        // Forward the real failure code instead of a generic inference error.
        if (!activated.ok)
          throw new InferenceContractError(activated.error)
      }

      const notReadyError = new Error('web-llm: model not loaded. Call activate() first.')

      try {
        return await defaultPerfTracer.withMeasure('inference', 'web-llm-generate', () => host.runExclusive(async () => {
          throwIfAborted(options?.signal)
          if (!host.rpc || host.phase !== 'ready')
            throw notReadyError

          host.touch()
          host.setPhase('busy')
          console.info('[web-llm] inference starting', { modelId: request.modelId, messages: request.messages })

          let text = ''
          // Two-tier inactivity timeout: a generous first-token budget (prefill of
          // the full chat history) then a tighter inter-token gap once decoding is
          // flowing.
          const idle = createIdleTimeout(GENERATE_FIRST_CHUNK_TIMEOUT, GENERATE_IDLE_TIMEOUT)
          try {
            await host.runOnGpu(MODEL_NAMES.WEB_LLM, GPU_PRIORITY.LLM_GENERATE, options?.signal, async ({ slot, crashSignal }) => {
              const signals = [idle.signal, crashSignal]
              if (options?.signal)
                signals.push(options.signal)
              const stream = host.rpc!.generate(
                request,
                {
                  signal: AbortSignal.any(signals),
                },
              )
              for await (const chunk of stream) {
                idle.reset()
                text += chunk.text
                emit({ type: 'delta', text: chunk.text })
                // Cooperative preemption point between tokens — lets a higher-priority
                // unit (e.g. a TTS generate) take the GPU mid-stream.
                await slot.yield()
              }
            })
          }
          catch (error) {
            // Caller cancellation is request-level: restore 'ready' and surface
            // AbortError (the outer catch exempts it from restart logic).
            if (options?.signal?.aborted) {
              host.setPhase('ready')
              throw new InferenceAbortError(typeof options.signal.reason === 'string'
                ? options.signal.reason
                : undefined)
            }
            // Inactivity timeout: worker wedged → TimeoutError routes through restart.
            if (idle.signal.aborted) {
              throw idle.signal.reason instanceof Error
                ? idle.signal.reason
                : new InferenceTimeoutError()
            }
            throw error
          }
          finally {
            idle.clear()
          }

          host.setPhase('ready')
          console.info('[web-llm] inference done', { chars: text.length })
          host.recordSuccess()
          return text
        }), { promptMessages: request.messages.length })
      }
      catch (error) {
        // notReadyError and caller cancellation are request-level — don't tear the
        // worker down or trigger restart logic.
        if (error !== notReadyError && (error as Error)?.name !== 'AbortError') {
          host.handleWorkerError(error instanceof Error
            ? error
            : new Error(String(error)))
        }
        throw error
      }
    })
  }

  return {
    manifest: WEB_LLM_PROVIDER_MANIFEST,
    activate,
    invoke: fromText(generate),
    terminate: () => host.terminate(),
    get loaded() { return loaded },
    get state() {
      return host.phase === 'busy'
        ? 'running'
        : host.phase
    },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let globalProvider: WebLlmProvider | null = null
const singletonMutex = new Mutex()

/** The global WebLLM provider, created on first use and re-created after a terminal state. */
export async function getWebLlmProvider(): Promise<WebLlmProvider> {
  return singletonMutex.runExclusive(async () => {
    if (
      !globalProvider
      || globalProvider.state === 'terminated'
      || globalProvider.state === 'error'
    ) {
      globalProvider?.terminate()
      globalProvider = await createSingleOwnerWebLlmProvider()
    }
    return globalProvider
  })
}
