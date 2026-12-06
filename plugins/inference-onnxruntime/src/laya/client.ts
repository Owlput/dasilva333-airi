/**
 * Laya System-1 decision engine.
 *
 * Implements `DecideEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * a state plus a set of questions in, one answer per question out — an answer
 * from the bounded vocabulary each question declares, never free-form text. The
 * kind is what separates it from a generator: Laya classifies, and a classifier
 * that produces arbitrary content is broken.
 *
 * The engine owns the catalog (int8 / fp16) and the worker call.
 * `createGpuWorkerHost` owns lifecycle, the GPU slot, device-loss resilience and
 * the OOM breaker.
 */

import type {
  ContractResult,
  DecideEngine,
  DecideManifest,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
  EngineStream,
} from '@proj-airi/inference-sdk/engine-contract'

import { defineInvoke, defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { errorMessageFrom } from '@moeru/std'
import { MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { consumeLoadStream, layaDecideEvent, layaLoadEvent, layaUnloadEvent, signalWithTimeout } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { Mutex } from 'async-mutex'

export type LayaPrecision = 'int8' | 'fp16'

/** The int8 checkpoint; the default catalog entry. */
export const LAYA_INT8_MODEL = 'tozp/laya-onnx'
/** The fp16 checkpoint, twice the download for the same answers. */
export const LAYA_FP16_MODEL = 'tozp/laya-onnx-fp16'

/**
 * What activation may select.
 *
 * `model` is a catalog id — the repo the worker fetches — and `useWebGpu`
 * chooses the backend. `force` drops a resident session before reloading, which
 * is what a wedged WASM session needs.
 */
export interface LayaActivationOptions extends EngineActivationOptions {
  /** Run on WebGPU instead of the default WASM. */
  useWebGpu?: boolean
  /** Reload even when the same model is resident. */
  force?: boolean
}

/** What a decision reads: the state to classify and the questions to answer. */
export interface LayaDecideInput {
  state: string | Record<string, unknown>
  questions: Record<string, unknown>
}

/** One answer: a member of the question's declared vocabulary, plus its confidence. */
export interface LayaAnswer {
  type?: 'choice' | 'score' | 'noul'
  choice?: string
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
  noul?: number
  legend?: Record<string, string>
}

/** One answer per question id, plus what it cost. */
export interface LayaDecision {
  answers: Record<string, LayaAnswer>
  usage: { input_tokens: number, output_tokens: number }
  latency_ms: number
}

/**
 * Decision options.
 *
 * `model`/`useWebGpu` only matter when nothing is resident (or another model
 * is): a decision always runs on the activated session, so selecting a model
 * mid-conversation would silently reload the worker.
 */
export interface LayaDecideOptions extends EngineInvokeOptions {
  /** Catalog id to activate first when the resident one differs. */
  model?: string
  /** Device for that on-demand activation. */
  useWebGpu?: boolean
}

/** What activation settled on. */
export interface LayaLoadedModel {
  /** The catalog id. */
  model: string
  precision: LayaPrecision
  /** The backend actually used. */
  device: string
}

/** Laya as the app sees it: the contract members plus its lifecycle state. */
export interface LayaEngine extends DecideEngine<LayaDecideInput, LayaDecision> {
  /** Load (or replace) the resident session. `model` is a catalog id. */
  activate: (options?: LayaActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Answer every question, activating (or reloading) the session it needs first. */
  decide: (input: LayaDecideInput, options?: LayaDecideOptions) => Promise<ContractResult<LayaDecision>>
  /**
   * The same answer as `decide`, as the one stream every engine answers.
   *
   * The decision is a structured record, not a string, so `ModalityValue.label`
   * is the erased `unknown` floor: a caller holding this engine gets
   * `LayaDecision` from the parameter here, and a caller that reached it by
   * capability (`findEngines({ writes: 'label' })`) narrows it itself.
   */
  invoke: (input: LayaDecideInput, options?: EngineInvokeOptions) => EngineStream<'label', LayaDecision>
  /** Drop the worker-side session, keeping the client for a later activation. */
  unload: () => Promise<ContractResult<void>>
  /** The load this engine settled on, or null before the first successful activation. */
  readonly loaded: LayaLoadedModel | null
  /** Lifecycle phase; `busy` is reported as `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this engine. */
  readonly deviceLossCount: number
}

/**
 * What Laya declares before any of its code runs.
 *
 * The catalog is closed at the two checkpoints the worker knows how to read: it
 * maps a catalog id to a precision and ignores anything else, so another id
 * would be a silent lie rather than a custom model.
 */
export const LAYA_ENGINE_MANIFEST: DecideManifest = {
  id: 'laya',
  kind: 'decide',
  name: 'Laya System-1',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'label',
  shape: 'unary',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-onnxruntime/laya/worker.ts' },
  catalog: {
    models: [
      { id: LAYA_INT8_MODEL, label: 'Laya INT8 (424 MB)', meta: { precision: 'int8' } },
      { id: LAYA_FP16_MODEL, label: 'Laya FP16 (843 MB)', meta: { precision: 'fp16' } },
    ],
  },
}

function createLayaRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, layaLoadEvent),
    decide: defineInvoke(context, layaDecideEvent),
    unload: defineInvoke(context, layaUnloadEvent),
  }
}

type LayaRpc = ReturnType<typeof createLayaRpc>

/** The precision a catalog id names; undefined for an id the catalog does not ship. */
function precisionOf(model: string | undefined): LayaPrecision | undefined {
  if (!model || model === LAYA_INT8_MODEL)
    return 'int8'
  if (model === LAYA_FP16_MODEL)
    return 'fp16'
  return undefined
}

export function createLayaEngine(workerUrl?: string | URL): LayaEngine {
  let loaded: LayaLoadedModel | null = null
  // The last successful activation, replayed by decide() when a crash/restart
  // left the worker bare.
  let lastActivation: LayaActivationOptions | null = null

  const host = createGpuWorkerHost<LayaRpc>({
    modelId: () => loaded ? `laya-${loaded.precision}` : MODEL_NAMES.LAYA,
    createWorker: () => workerUrl != null
      ? new Worker(workerUrl, { type: 'module' })
      : new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createLayaRpc,
    onTerminate: () => {
      removeInferenceStatus(MODEL_NAMES.LAYA)
      loaded = null
    },
  })

  function estimateFor(precision: LayaPrecision): number {
    return MODEL_VRAM_ESTIMATES[`laya-${precision}`] ?? 500 * 1024 * 1024
  }

  /** The activation itself, throwing; `activate` reports the failure instead. */
  async function activateOrThrow(options?: LayaActivationOptions): Promise<EngineActivationReport> {
    const precision = precisionOf(options?.model)
    if (!precision) {
      throw new Error(`unknown Laya model '${options?.model}'; this engine runs ${LAYA_INT8_MODEL} or ${LAYA_FP16_MODEL}`)
    }

    const useWebGpu = options?.useWebGpu ?? false

    // Same precision already resident: activation is a no-op unless forced, and
    // the report names what is actually loaded rather than what was asked for.
    if (loaded && loaded.precision === precision && !options?.force)
      return { model: loaded.model, details: { precision, device: loaded.device } }

    throwIfAborted(options?.signal)

    return host.runExclusive(async () => {
      throwIfAborted(options?.signal)
      host.setPhase('loading')
      updateInferenceStatus(MODEL_NAMES.LAYA, { state: 'downloading', device: (useWebGpu ? 'webgpu' : 'wasm') as any })
      const rpc = options?.force ? host.reset() : host.ensure()

      return host.runOnGpu(MODEL_NAMES.LAYA, GPU_PRIORITY.LAYA_LOAD, options?.signal, async ({ crashSignal }) => {
        throwIfAborted(options?.signal)
        const stream = rpc.load(
          { device: useWebGpu ? 'webgpu' : 'wasm', dtype: precision, model: precision === 'fp16' ? LAYA_FP16_MODEL : LAYA_INT8_MODEL },
          { signal: AbortSignal.any([signalWithTimeout(options?.signal, TIMEOUTS.LAYA_LOAD), crashSignal]) },
        )
        try {
          const info = await consumeLoadStream(stream, (p) => {
            updateInferenceStatus(MODEL_NAMES.LAYA, { progress: p })
            options?.onProgress?.(p)
          }).catch((error) => {
            if (options?.signal?.aborted)
              throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
            throw error
          })
          host.allocate(MODEL_NAMES.LAYA, estimateFor(precision))
          loaded = { model: precision === 'fp16' ? LAYA_FP16_MODEL : LAYA_INT8_MODEL, precision, device: info.device }
          // Replay needs only the two choices, not the abort signal or `force`
          // that this particular call happened to carry.
          lastActivation = { model: loaded.model, useWebGpu }
          host.setPhase('ready')
          updateInferenceStatus(MODEL_NAMES.LAYA, { state: 'ready', device: info.device as any })
          host.recordSuccess()

          return { model: loaded.model, details: { precision, device: info.device } }
        }
        catch (error) {
          host.setPhase('error')
          updateInferenceStatus(MODEL_NAMES.LAYA, { state: 'error' })
          throw error
        }
      })
    })
  }

  async function activate(options?: LayaActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    try {
      return { ok: true, value: await activateOrThrow(options) }
    }
    catch (error) {
      // Cancellation is not a worker failure and must not trigger restart logic.
      if ((error as Error)?.name !== 'AbortError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function decide(
    input: LayaDecideInput,
    options?: LayaDecideOptions,
  ): Promise<ContractResult<LayaDecision>> {
    try {
      throwIfAborted(options?.signal)

      // A crash/restart respawns a bare worker ('idle'): replay the last
      // activation rather than failing the decision.
      if (host.phase === 'idle') {
        const replayed = await activate(lastActivation
          ? { ...lastActivation, signal: options?.signal }
          : { model: options?.model, useWebGpu: options?.useWebGpu, signal: options?.signal })
        if (!replayed.ok)
          return replayed
      }
      else if (options?.model && loaded && loaded.model !== options.model) {
        // Asking for another checkpoint is a reload, not a silent no-op.
        const reloaded = await activate({ model: options.model, useWebGpu: options?.useWebGpu, force: true, signal: options?.signal })
        if (!reloaded.ok)
          return reloaded
      }

      const value = await host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw new Error('Laya model not loaded. Call activate() first.')
        host.touch()
        host.setPhase('busy')
        try {
          const result = await host.runOnGpu(MODEL_NAMES.LAYA, GPU_PRIORITY.LAYA_DECIDE, options?.signal, async ({ crashSignal }) => {
            const signals = [signalWithTimeout(options?.signal, TIMEOUTS.LAYA_DECIDE), crashSignal]
            if (options?.signal)
              signals.push(options.signal)
            return await host.rpc!.decide(
              {
                state: input.state as any,
                questions: input.questions,
                precision: loaded?.precision ?? 'int8',
                useWebGpu: lastActivation?.useWebGpu ?? options?.useWebGpu,
              },
              { signal: AbortSignal.any(signals) },
            )
          })
          host.setPhase('ready')
          host.recordSuccess()
          return { answers: result.answers, usage: result.usage, latency_ms: result.latency_ms }
        }
        catch (error) {
          if (options?.signal?.aborted) {
            host.setPhase('ready')
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          }
          host.setPhase('error')
          throw error
        }
      })

      return { ok: true, value }
    }
    catch (error) {
      // A wedge is the one failure that must restart the worker; a caller abort
      // and a refusal are request-level.
      if ((error as Error)?.name !== 'AbortError'
        && (errorMessageFrom(error)?.includes('timed out') || (error as Error)?.name === 'TimeoutError')) {
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      }
      return { ok: false, error: toContractFailure(error) }
    }
  }

  async function unload(): Promise<ContractResult<void>> {
    // Best-effort by design: the worker may already be gone, and a session that
    // cannot answer `unload` is still released by `unloadWorker` below.
    try {
      await host.rpc?.unload(undefined as any).catch(() => {})
    }
    finally {
      await host.unloadWorker().catch(() => {})
      loaded = null
    }
    return { ok: true, value: undefined }
  }

  return {
    manifest: LAYA_ENGINE_MANIFEST,
    activate,
    decide,
    invoke: unary<'label', LayaDecideInput, LayaDecision>(decide),
    unload,
    terminate: host.terminate,
    get loaded() { return loaded },
    get state() { return host.phase === 'busy' ? 'running' : host.phase },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let globalEngine: LayaEngine | null = null
const singletonMutex = new Mutex()

/** The process-wide Laya engine; the worker spawns on first use. */
export async function getLayaEngine(): Promise<LayaEngine> {
  return singletonMutex.runExclusive(async () => {
    if (!globalEngine || globalEngine.state === 'terminated' || globalEngine.state === 'error') {
      globalEngine?.terminate()
      globalEngine = createLayaEngine()
    }
    return globalEngine
  })
}
