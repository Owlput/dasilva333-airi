/**
 * Attention Ecology Guard engine.
 *
 * Implements `DecideEngine` from `@proj-airi/inference-sdk/engine-contract`: one
 * captured frame in, one outcome out of `BASELINE` | `IGNORE` | `NOTE` |
 * `PROMOTE` — "is this frame worth looking at, and how hard". The result carries
 * the evidence for the decision (the hash delta, the CLIP novelty, the OCR and
 * interest-tag hits, and on a promotion the caption summary), because the caller
 * acts on both: the decision routes the tick, the evidence becomes what the
 * assistant says about it.
 *
 * The stages that produce that evidence are not one engine each: a cheap hash
 * comparison, a CLIP novelty read, a localized OCR pass and — only when the tick
 * is promoted — a Moondream2 caption. They are the internals of this decider,
 * which is why the kind is `decide` and not four engines.
 *
 * `statefulness` is `session`: the decision compares this frame with the previous
 * one and with a rolling context centroid, so a call does not stand alone.
 */

import type { AttentionGuardProcessResult } from '@proj-airi/inference-sdk/contract'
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
import { MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { attentionGuardLoadEvent, attentionGuardProcessEvent, attentionGuardUnloadEvent, consumeLoadStream, signalWithTimeout } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'

/**
 * What activation may select.
 *
 * The cascade itself is fixed (hash → CLIP → OCR → optional caption), so there is
 * no catalog and no model id: `enableVlm` is the one choice, and it decides
 * whether the promotion stage can caption.
 */
export interface AttentionGuardActivationOptions extends EngineActivationOptions {
  /** Prime Moondream2 so a promoted tick can be captioned. */
  enableVlm?: boolean
}

/** What a decision reads: one captured frame and the interest tags to match. */
export interface AttentionGuardDecideInput {
  /** Frame as a data URL; omitted when `pngBytes` is supplied. */
  dataUrl: string
  width: number
  height: number
  /** User/character interest keywords (e.g. `['AIRI', 'chat_window']`). */
  interestTags?: string[]
  /** PNG bytes, preferred over `dataUrl`: one transfer instead of a clone. */
  pngBytes?: ArrayBuffer
  /** Memory-pressure hint: the worker runs the cheap downscale-only OCR path. */
  degraded?: boolean
}

/** What activation settled on. */
export interface AttentionGuardLoadedModel {
  /** Whether the caption stage is primed. */
  enableVlm: boolean
  device: string
}

/**
 * What the guard declares before any of its code runs.
 *
 * One cascade, so one model: the catalog names the cascade itself rather than
 * offering a choice, and `activate` accepts that id as a synonym for the default.
 * `determinism` is `sampled` because a promoted tick is captioned by a VLM — the
 * decision is not, but the artifact carries the caption, and a result cache must
 * not hand the previous tick's sentence to this one.
 */
export const ATTENTION_GUARD_ENGINE_MANIFEST: DecideManifest = {
  id: 'attention-guard',
  kind: 'decide',
  name: 'Attention Ecology Guard',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['image'],
  writes: 'label',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'session',
  requirements: { webgpu: true, wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-transformers/attention-guard/worker.ts' },
  catalog: {
    models: [{ id: MODEL_NAMES.ATTENTION_GUARD, label: 'Attention ecology cascade' }],
  },
}

const LOAD_TIMEOUT = TIMEOUTS.ATTENTION_GUARD_LOAD
const PROCESS_TIMEOUT = TIMEOUTS.ATTENTION_GUARD_PROCESS

/** The guard as the app sees it: the contract members plus its lifecycle state. */
export interface AttentionGuardEngine extends DecideEngine<AttentionGuardDecideInput, AttentionGuardProcessResult> {
  /** Load the cascade. `enableVlm` primes the caption stage; there is no model id. */
  activate: (options?: AttentionGuardActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Decide one captured frame. */
  decide: (input: AttentionGuardDecideInput, options?: EngineInvokeOptions) => Promise<ContractResult<AttentionGuardProcessResult>>
  /**
   * The same answer as `decide`, as the one stream every engine answers.
   *
   * The outcome is a structured object, not a string, so a caller that reached
   * this engine by capability (`findEngines({ writes: 'label' })`) holds the
   * erased `unknown` floor and narrows it itself.
   */
  invoke: (input: AttentionGuardDecideInput, options?: EngineInvokeOptions) => EngineStream<'label', AttentionGuardProcessResult>
  /** Drop the worker-side sessions, keeping the client for a later activation. */
  unload: () => Promise<ContractResult<void>>
  /** The load this engine settled on, or null before the first successful activation. */
  readonly loaded: AttentionGuardLoadedModel | null
  /** Lifecycle phase; a decision in flight is `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this engine. */
  readonly deviceLossCount: number
}

function createAttentionGuardRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, attentionGuardLoadEvent),
    process: defineInvoke(context, attentionGuardProcessEvent),
    unload: defineInvoke(context, attentionGuardUnloadEvent),
  }
}

type AttentionGuardRpc = ReturnType<typeof createAttentionGuardRpc>

export function createAttentionGuardEngine(): AttentionGuardEngine {
  let loaded: AttentionGuardLoadedModel | null = null
  // The last successful activation, replayed by decide() when a crash/restart
  // left the worker bare.
  let lastActivation: AttentionGuardActivationOptions | null = null

  const host = createGpuWorkerHost<AttentionGuardRpc>({
    modelId: MODEL_NAMES.ATTENTION_GUARD,
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createAttentionGuardRpc,
    onTerminate: () => {
      removeInferenceStatus(MODEL_NAMES.ATTENTION_GUARD)
      loaded = null
    },
  })

  /** The activation itself, throwing; `activate` reports the failure instead. */
  async function activateOrThrow(options?: AttentionGuardActivationOptions): Promise<EngineActivationReport> {
    // The catalog publishes the one cascade under its own id. That id is the
    // default by another name; any *other* id would be asking for a model the
    // guard does not have.
    if (options?.model && options.model !== MODEL_NAMES.ATTENTION_GUARD)
      throw new Error(`the attention guard cascade is fixed; '${options.model}' is not a selectable model`)

    const enableVlm = options?.enableVlm ?? false
    const requestedDevice = host.promoteDevice('webgpu')
    throwIfAborted(options?.signal)

    return host.runExclusive(async () => {
      throwIfAborted(options?.signal)
      host.setPhase('loading')
      updateInferenceStatus(MODEL_NAMES.ATTENTION_GUARD, { state: 'downloading', device: requestedDevice as any })

      return host.runOnGpu(MODEL_NAMES.ATTENTION_GUARD, GPU_PRIORITY.ATTENTION_GUARD_LOAD, options?.signal, async ({ crashSignal }) => {
        throwIfAborted(options?.signal)
        const rpc = host.ensure()

        const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined

        const stream = rpc.load(
          { device: requestedDevice, hfToken, enableVlm },
          { signal: AbortSignal.any([signalWithTimeout(options?.signal, LOAD_TIMEOUT), crashSignal]) },
        )

        let info
        try {
          info = await consumeLoadStream(stream, (progress) => {
            updateInferenceStatus(MODEL_NAMES.ATTENTION_GUARD, { progress })
            options?.onProgress?.(progress)
          }).catch((error) => {
            if (options?.signal?.aborted)
              throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
            throw error
          })
        }
        catch (error) {
          host.setPhase('error')
          updateInferenceStatus(MODEL_NAMES.ATTENTION_GUARD, { state: 'error' })
          throw error
        }

        // CLIP towers always resident; Moondream2 (opt-in) is the heavy add.
        host.allocate(MODEL_NAMES.ATTENTION_GUARD, MODEL_VRAM_ESTIMATES['attention-guard-clip'] ?? 250 * 1024 * 1024)
        if (enableVlm)
          host.allocate(MODEL_NAMES.ATTENTION_GUARD, MODEL_VRAM_ESTIMATES['attention-guard-vlm'] ?? 700 * 1024 * 1024)

        loaded = { enableVlm, device: info.device }
        lastActivation = { enableVlm }

        host.setPhase('ready')
        updateInferenceStatus(MODEL_NAMES.ATTENTION_GUARD, { state: 'ready', device: info.device as any })
        host.recordSuccess()

        return { details: { enableVlm, device: info.device } }
      })
    })
  }

  async function activate(options?: AttentionGuardActivationOptions): Promise<ContractResult<EngineActivationReport>> {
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
    input: AttentionGuardDecideInput,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<AttentionGuardProcessResult>> {
    try {
      throwIfAborted(options?.signal)

      // Load-on-demand: a bare worker (after a restart) or a first tick activates
      // with the configuration that was last settled on.
      if (host.phase !== 'ready' || !host.rpc) {
        const activated = await activate({ ...lastActivation, signal: options?.signal })
        if (!activated.ok)
          return activated
      }

      const notReadyError = new Error('Attention Ecology Guard not loaded. Call activate() first.')
      const cleanInterestTags = Array.isArray(input.interestTags) ? Array.from(input.interestTags).map(t => String(t)) : []

      const value = await defaultPerfTracer.withMeasure('inference', 'attention-guard-process', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError

        host.touch()
        host.setPhase('busy')

        let result
        try {
          // NOTICE: when raw bytes are available the multi-MB dataUrl string is
          // omitted from the worker hop and the buffer is transferred (neutered
          // on send) instead of structured-cloned — peak native per slow tick
          // drops from ~2 copies to 1. Runtimes without transfer support fall
          // back to cloning, which stays correct.
          const pngBytes = input.pngBytes && input.pngBytes.byteLength > 0
            ? input.pngBytes
            : undefined
          result = await host.runOnGpu(
            MODEL_NAMES.ATTENTION_GUARD,
            GPU_PRIORITY.ATTENTION_GUARD_PROCESS,
            options?.signal,
            ({ crashSignal }) => host.rpc!.process(
              {
                dataUrl: pngBytes ? undefined : input.dataUrl,
                pngBytes,
                width: input.width,
                height: input.height,
                interestTags: cleanInterestTags,
                degraded: input.degraded,
              },
              {
                signal: AbortSignal.any([signalWithTimeout(options?.signal, PROCESS_TIMEOUT), crashSignal]),
                ...(pngBytes ? { transfer: [pngBytes] } : {}),
              } as any,
            ),
          )
        }
        catch (error) {
          if (options?.signal?.aborted) {
            host.setPhase('ready')
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          }
          throw error
        }

        host.setPhase('ready')
        host.recordSuccess()
        return result
      }))

      return { ok: true, value }
    }
    catch (error) {
      // notReadyError and caller cancellation are request-level — don't tear the
      // worker down or trigger restart logic.
      if ((error as Error)?.name !== 'AbortError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error) }
    }
  }

  async function unload(): Promise<ContractResult<void>> {
    // Best-effort by design: the worker may already be gone, and a session that
    // cannot answer `unload` is still released by `unloadWorker` below.
    try {
      await host.rpc?.unload().catch(() => {})
    }
    finally {
      await host.unloadWorker().catch(() => {})
      loaded = null
    }
    return { ok: true, value: undefined }
  }

  return {
    manifest: ATTENTION_GUARD_ENGINE_MANIFEST,
    activate,
    decide,
    invoke: unary<'label', AttentionGuardDecideInput, AttentionGuardProcessResult>(decide),
    unload,
    terminate: () => host.terminate(),
    get loaded() { return loaded },
    get state() { return host.phase === 'busy' ? 'running' : host.phase },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let sharedEngine: AttentionGuardEngine | null = null

/** The process-wide attention guard engine; the worker spawns on first use. */
export function getAttentionGuardEngine(): AttentionGuardEngine {
  sharedEngine ??= createAttentionGuardEngine()
  return sharedEngine
}
