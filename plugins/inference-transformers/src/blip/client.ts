/**
 * Local vision (BLIP / WD14 tagger) engine.
 *
 * Implements `ConvertEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * one image in, one caption out. The image is named by reference (URL, canvas
 * data URL or base64) and the worker reads it; nothing about the pixels crosses
 * the contract.
 *
 * The engine owns the BLIP contract and the tagging thresholds. Worker
 * lifecycle, device-loss resilience and the GPU slot belong to the host
 * (`createGpuWorkerHost`, `gpu-executor`) as for every other engine.
 */

import type {
  ContractResult,
  ConvertEngine,
  ConvertManifest,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
  EngineStream,
} from '@proj-airi/inference-sdk/engine-contract'

import { defineInvoke, defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { DEFAULT_LOCAL_VISION_MODEL, LOCAL_VISION_MODELS, MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { blipLoadEvent, blipProcessEvent, blipUnloadEvent, consumeLoadStream, signalWithTimeout } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'

/**
 * What a local-vision conversion reads: the image and, for the WD taggers, the
 * two confidence floors that decide which tags survive.
 */
export interface BlipConvertInput {
  /** Image URL, canvas data URL, or base64 payload. */
  imageUrl: string
  generalThreshold?: number
  characterThreshold?: number
}

/** The load this engine settled on. */
export interface BlipLoadedModel {
  /** Hugging Face repo the worker loaded. */
  model: string
  /** Device the worker actually used, post-fallback. */
  device: string
}

export interface LocalVisionEngine extends ConvertEngine<BlipConvertInput, string> {
  /** The same answer as `convert`, as the one stream every engine answers. */
  invoke: (input: BlipConvertInput, options?: EngineInvokeOptions) => EngineStream<'text'>
  /** Load (or replace) the resident tagger. `model` is a Hugging Face repo. */
  activate: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** The load this engine settled on, or null before the first successful one. */
  readonly loaded: BlipLoadedModel | null
  readonly state: 'idle' | 'loading' | 'ready' | 'processing' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this engine. */
  readonly deviceLossCount: number
}

/**
 * What BLIP declares before any of its code runs.
 *
 * The `catalog` is the curated list the provider offers, not a closed set: the
 * worker takes any Hugging Face WD-tagger repo, so an id outside it is a custom
 * model, not an error — unlike Kokoro, whose voices and quantizations are fixed
 * and can therefore be refused.
 */
export const LOCAL_VISION_ENGINE_MANIFEST: ConvertManifest = {
  id: 'blip',
  kind: 'convert',
  name: 'Local Vision (WD Tagger)',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['image'],
  writes: 'text',
  shape: 'unary',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'stateless',
  requirements: { webgpu: true, worker: true },
  entry: { worker: '@proj-airi/inference-transformers/blip/worker.ts' },
  catalog: {
    models: LOCAL_VISION_MODELS.map(model => ({
      id: model.id,
      label: model.name,
      meta: { description: model.description },
    })),
  },
}

const LOAD_TIMEOUT = TIMEOUTS.LOCAL_VISION_LOAD
const PROCESS_TIMEOUT = TIMEOUTS.LOCAL_VISION_PROCESS

function createBlipRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, blipLoadEvent),
    process: defineInvoke(context, blipProcessEvent),
    unload: defineInvoke(context, blipUnloadEvent),
  }
}

type BlipRpc = ReturnType<typeof createBlipRpc>

export function createLocalVisionEngine(): LocalVisionEngine {
  let loaded: BlipLoadedModel | null = null

  const host = createGpuWorkerHost<BlipRpc>({
    modelId: MODEL_NAMES.BLIP,
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createBlipRpc,
    onTerminate: () => removeInferenceStatus(MODEL_NAMES.BLIP),
  })

  async function activate(options?: EngineActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    const model = options?.model ?? DEFAULT_LOCAL_VISION_MODEL

    // NOTICE: proactive WASM promotion after repeated device-loss events; the
    // worker's own per-load fallback chain handles transient ones.
    const requestedDevice = host.promoteDevice('webgpu')

    try {
      throwIfAborted(options?.signal)

      const result = await host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        host.setPhase('loading')
        updateInferenceStatus(MODEL_NAMES.BLIP, { state: 'downloading', device: requestedDevice as any })

        return host.runOnGpu(MODEL_NAMES.BLIP, GPU_PRIORITY.BLIP_LOAD, options?.signal, async ({ crashSignal }) => {
          throwIfAborted(options?.signal)
          const rpc = host.ensure()

          const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined

          const stream = rpc.load(
            { device: requestedDevice, model, hfToken },
            { signal: AbortSignal.any([signalWithTimeout(options?.signal, LOAD_TIMEOUT), crashSignal]) },
          )

          let info
          try {
            info = await consumeLoadStream(stream, (progress) => {
              updateInferenceStatus(MODEL_NAMES.BLIP, { progress })
              options?.onProgress?.(progress)
            }).catch((error) => {
              // Normalize caller-driven aborts so the outer catch reports CANCELLED.
              if (options?.signal?.aborted)
                throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
              throw error
            })
          }
          catch (error) {
            host.setPhase('error')
            updateInferenceStatus(MODEL_NAMES.BLIP, { state: 'error' })
            throw error
          }

          // Allocate memory estimate
          const estimate = model.toLowerCase().includes('blip2')
            ? 2000 * 1024 * 1024 // ~2 GB for BLIP-2
            : MODEL_VRAM_ESTIMATES[MODEL_NAMES.BLIP] ?? 400 * 1024 * 1024

          host.allocate(MODEL_NAMES.BLIP, estimate)
          host.setPhase('ready')
          updateInferenceStatus(MODEL_NAMES.BLIP, { state: 'ready', device: info.device as any })
          host.recordSuccess()

          loaded = { model, device: info.device }
          return loaded
        })
      })

      return {
        ok: true,
        value: { model: result.model, details: { device: result.device } },
      }
    }
    catch (error) {
      if ((error as Error)?.name !== 'AbortError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function convert(
    input: BlipConvertInput,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<string>> {
    const notReadyError = new Error('Local vision model not loaded. Call activate() first.')
    // A completed invoke that returns no text is a dropped result, not a valid
    // empty caption — surface it at the request level instead of resolving ''.
    const emptyCaptionError = new Error('inference: blip returned an empty caption')

    try {
      throwIfAborted(options?.signal)

      const caption = await defaultPerfTracer.withMeasure('inference', 'blip-process', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError

        host.touch()
        host.setPhase('busy')

        let result
        try {
          result = await host.runOnGpu(MODEL_NAMES.BLIP, GPU_PRIORITY.BLIP_PROCESS, options?.signal, ({ crashSignal }) => host.rpc!.process(
            {
              imageUrl: input.imageUrl,
              generalThreshold: input.generalThreshold,
              characterThreshold: input.characterThreshold,
            },
            { signal: AbortSignal.any([signalWithTimeout(options?.signal, PROCESS_TIMEOUT), crashSignal]) },
          ))
        }
        catch (error) {
          if (options?.signal?.aborted) {
            host.setPhase('ready')
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          }
          throw error
        }

        if (!result.text) {
          host.setPhase('ready')
          throw emptyCaptionError
        }

        host.setPhase('ready')
        host.recordSuccess()
        return result.text
      }))

      return { ok: true, value: caption }
    }
    catch (error) {
      // Request-level failures keep the worker and the loaded model intact.
      const requestLevel = error === notReadyError
        || error === emptyCaptionError
        || (error as Error)?.name === 'AbortError'
      if (!requestLevel)
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'inference') }
    }
  }

  return {
    manifest: LOCAL_VISION_ENGINE_MANIFEST,
    activate,
    convert,
    invoke: unary<'text', BlipConvertInput, string>(convert),
    terminate: host.terminate,
    get loaded() { return loaded },
    get state() { return host.phase === 'busy' ? 'processing' : host.phase },
    get deviceLossCount() { return host.deviceLossCount },
  }
}
