/**
 * web-rwkv (WebGPU RWKV) engine.
 *
 * Implements `GenerateEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * one templated RWKV prompt in, text out as a stream of deltas. The engine also
 * owns one thing no kind interface describes — `stateDelta`, the salience probe
 * that rides the same worker — so it is an extra member rather than a second
 * kind.
 *
 * The engine owns the model resolution (a `.safetensors`/`.prefab` URL, a vocab
 * URL and a quantization mode). It owns none of the mechanics: worker lifecycle,
 * the shared GPU slot and device-loss resilience are delegated to
 * {@link createGpuWorkerHost} — so RWKV generation is scheduled against TTS/ASR
 * on the one GPU (it outranks STT, yields to TTS; see {@link GPU_PRIORITY}).
 *
 * web-rwkv is WebGPU-only (no WASM/CPU backend), so — unlike kokoro/whisper —
 * this engine never promotes to `wasm` on device loss; the host simply restarts
 * the worker and retries on WebGPU.
 */

import type { WebRwkvGenerateRequest, WebRwkvStateDeltaRequest, WebRwkvStateDeltaResult } from '@proj-airi/inference-sdk/contract'
import type {
  ContractResult,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
  EngineStream,
  GenerateEngine,
  GenerateEvent,
  GenerateManifest,
} from '@proj-airi/inference-sdk/engine-contract'

import { defineInvoke, defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { MODEL_NAMES, TIMEOUTS, WEB_RWKV_MODELS } from '@proj-airi/inference-sdk/constants'
import { consumeLoadStream, createIdleTimeout, signalWithTimeout, webRwkvGenerateEvent, webRwkvLoadEvent, webRwkvStateDeltaEvent } from '@proj-airi/inference-sdk/contract'
import { fromText, INFERENCE_ENGINE_CONTRACT_VERSION, InferenceContractError, streamFromProducer, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, InferenceTimeoutError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'
import { Mutex } from 'async-mutex'

export type WebRwkvQuantization = 'none' | 'nf4' | 'int8'

/**
 * What activation may select.
 *
 * `model` is a catalog id from the manifest — for this engine the id *is* the
 * `.safetensors` URL in web-rwkv layout — or any custom URL. `vocab` and
 * `quantization` are the two choices RWKV makes about how to read those weights.
 */
export interface WebRwkvActivationOptions extends EngineActivationOptions {
  /** Tokenizer vocab URL. Omit for the worker's bundled RWKV World vocab. */
  vocab?: string
  /** Requested precision; a catalog entry without a prefab resolves to `none` (see {@link resolveWebRwkvQuantization}). */
  quantization?: WebRwkvQuantization
}

/** The load this engine settled on, after catalog resolution. */
export interface WebRwkvLoadedModel {
  /** The model URL (or catalog id) that was asked for. */
  model: string
  /** The URL the worker fetched — a `.prefab` when the catalog entry has one. */
  source: string
  /** Vocab URL; empty when the worker used its bundled RWKV World vocab. */
  vocab: string
  /** The quantization the worker loaded. */
  quantization: WebRwkvQuantization
}

/**
 * web-rwkv as the app sees it: the contract members plus the salience probe and
 * the engine-specific state a chat consumer needs.
 */
export interface WebRwkvEngine extends GenerateEngine<WebRwkvGenerateRequest, string> {
  /**
   * The same answer as `generate`, as the one stream every engine answers.
   *
   * Deltas arrive as items; the last one carries the whole text and is marked
   * `done`, so a consumer that only wants the answer never reassembles.
   */
  invoke: (request: WebRwkvGenerateRequest, options?: EngineInvokeOptions) => EngineStream<'text'>
  /** Load (or replace) the resident model from a catalog id or a custom URL. */
  activate: (options?: WebRwkvActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /**
   * Phase 6 salience probe: ingest a turn's display text into the worker-side
   * probe chain and answer per-layer cosine deltas.
   *
   * Not a kind call — it reports readings, but they are a single unary answer
   * computed after a generation, so it is an engine extra (a `measure` engine
   * streams readings instead) rather than the interface of this engine.
   */
  stateDelta: (request: WebRwkvStateDeltaRequest, options?: EngineInvokeOptions) => Promise<ContractResult<WebRwkvStateDeltaResult>>
  /** The load this engine settled on, or null before the first successful activation. */
  readonly loaded: WebRwkvLoadedModel | null
  /** Lifecycle phase; `busy` is reported as `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this engine. */
  readonly deviceLossCount: number
}

/**
 * What web-rwkv declares before any of its code runs.
 *
 * `shape` is `streaming` (deltas as the RNN decodes) and `residency` is
 * `resident`. The catalog is curated but open: a custom safetensors URL is a
 * legal model id, so a UI lists these and may accept another URL beside them.
 */
export const WEB_RWKV_ENGINE_MANIFEST: GenerateManifest = {
  id: 'web-rwkv',
  kind: 'generate',
  name: 'Web-RWKV',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'text',
  shape: 'streaming',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { webgpu: true, opfs: true, worker: true },
  entry: { worker: '@proj-airi/inference-web-rwkv/web-rwkv/worker.ts' },
  catalog: {
    models: WEB_RWKV_MODELS.map(model => ({
      id: model.id,
      label: model.name,
      meta: {
        vramMB: model.vramMB,
        params: model.params,
        layers: model.layers,
        quantization: Object.keys(model.quantUrls ?? {}),
      },
    })),
  },
}

const LOAD_TIMEOUT = TIMEOUTS.WEB_RWKV_LOAD
const GENERATE_FIRST_CHUNK_TIMEOUT = TIMEOUTS.WEB_RWKV_GENERATE_FIRST_CHUNK
const GENERATE_IDLE_TIMEOUT = TIMEOUTS.WEB_RWKV_GENERATE_IDLE

/**
 * Bind the Eventa invoke clients to a freshly created worker. Both load and
 * generate are server-streaming invokes; the salience probe is unary.
 */
function createWebRwkvRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, webRwkvLoadEvent),
    generate: defineStreamInvoke(context, webRwkvGenerateEvent),
    // Phase 6 salience probe: unary invoke (small per-layer result, no stream).
    stateDelta: defineInvoke(context, webRwkvStateDeltaEvent),
  }
}

type WebRwkvRpc = ReturnType<typeof createWebRwkvRpc>

/**
 * Resolve the effective model URL and quantization mode for Web-RWKV.
 *
 * If a known catalog model has a pre-quantized .prefab URL for the requested mode (e.g. 1.5B NF4/Int8),
 * it resolves directly to the .prefab URL and preserves the quantization mode.
 * For safetensors models without prefabs, on-the-fly shader quantization is only supported for custom non-G1 models.
 */
export function resolveWebRwkvModelUrl(model: string, requested?: WebRwkvQuantization): string {
  if (requested && requested !== 'none') {
    const known = WEB_RWKV_MODELS.find(m => m.id === model)
    if (known?.quantUrls?.[requested]) {
      return known.quantUrls[requested]
    }
  }
  return model
}

export function resolveWebRwkvQuantization(model: string, requested?: WebRwkvQuantization): WebRwkvQuantization {
  if (requested && requested !== 'none') {
    const known = WEB_RWKV_MODELS.find(m => m.id === model)
    // If the model has a pre-quantized .prefab URL, the quant mode is supported cleanly!
    if (known?.quantUrls?.[requested])
      return requested
    // Fall back to FP16 only if it's a known G1 safetensors model lacking a pre-baked prefab
    if (known) {
      console.warn('[web-rwkv] on-the-fly quantization unsupported for G1 safetensors in this build; falling back to FP16', { model, requested })
      return 'none'
    }
  }
  return requested ?? 'none'
}

export function createWebRwkvEngine(): WebRwkvEngine {
  let loaded: WebRwkvLoadedModel | null = null
  // The last successful activation, replayed by generate()'s load-on-demand
  // guard after a crash/restart left the worker bare.
  let lastActivation: WebRwkvActivationOptions | null = null

  const host = createGpuWorkerHost<WebRwkvRpc>({
    modelId: MODEL_NAMES.WEB_RWKV,
    createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createWebRwkvRpc,
    onTerminate: () => {
      removeInferenceStatus(MODEL_NAMES.WEB_RWKV)
      loaded = null
    },
  })

  /** The activation itself, throwing; `activate` reports the failure instead. */
  async function activateOrThrow(options?: WebRwkvActivationOptions): Promise<EngineActivationReport> {
    const model = options?.model
    if (!model)
      throw new Error('web-rwkv activation needs a model URL (a catalog id or a custom .safetensors URL)')

    // NF4/Int8 quantization produces garbled output on RWKV-7 G1 checkpoints in
    // the bundled wasm build (verified on 1.5B across modes, with and without a
    // f16 tail) — force known G1 catalog models back to FP16. Custom URLs (e.g.
    // RWKV-6/5, where quant kernels work) keep the requested mode.
    const effectiveQuantization = resolveWebRwkvQuantization(model, options?.quantization)
    const actualModelUrl = resolveWebRwkvModelUrl(model, effectiveQuantization)

    return defaultPerfTracer.withMeasure('inference', 'web-rwkv-load-model', () => host.runExclusive(async () => {
      throwIfAborted(options?.signal)
      host.setPhase('loading')
      console.info('[web-rwkv] loading model', { model, actualModelUrl, vocab: options?.vocab, quantization: effectiveQuantization })
      updateInferenceStatus(MODEL_NAMES.WEB_RWKV, { state: 'downloading', device: 'webgpu' })

      const rpc = host.ensure()

      return host.runOnGpu(MODEL_NAMES.WEB_RWKV, GPU_PRIORITY.LLM_LOAD, options?.signal, async ({ crashSignal }) => {
        throwIfAborted(options?.signal)

        const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined
        const stream = rpc.load(
          { device: 'webgpu', model: actualModelUrl, vocab: options?.vocab, hfToken, quantization: effectiveQuantization },
          { signal: AbortSignal.any([signalWithTimeout(options?.signal, LOAD_TIMEOUT), crashSignal]) },
        )

        await consumeLoadStream(stream, (progress) => {
          updateInferenceStatus(MODEL_NAMES.WEB_RWKV, { progress })
          options?.onProgress?.(progress)
        }).catch((error) => {
          if (options?.signal?.aborted)
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          throw error
        })

        const known = WEB_RWKV_MODELS.find(m => m.id === model)
        let vramMB = known?.vramMB ?? 512
        if (effectiveQuantization === 'nf4')
          vramMB = Math.round(vramMB * 0.4)
        else if (effectiveQuantization === 'int8')
          vramMB = Math.round(vramMB * 0.65)

        host.allocate(MODEL_NAMES.WEB_RWKV, vramMB * 1024 * 1024)
        loaded = { model, source: actualModelUrl, vocab: options?.vocab ?? '', quantization: effectiveQuantization }
        lastActivation = { ...options, model }

        host.setPhase('ready')
        console.info('[web-rwkv] model loaded', { model, vocab: options?.vocab, vramMB, quantization: effectiveQuantization })
        updateInferenceStatus(MODEL_NAMES.WEB_RWKV, { state: 'ready', device: 'webgpu' })
        host.recordSuccess()

        return { model, details: { source: actualModelUrl, vocab: options?.vocab, quantization: effectiveQuantization } }
      })
    }), { quantization: effectiveQuantization })
  }

  async function activate(options?: WebRwkvActivationOptions): Promise<ContractResult<EngineActivationReport>> {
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

  function generate(
    request: WebRwkvGenerateRequest,
    options?: EngineInvokeOptions,
  ): AsyncIterable<GenerateEvent<string>> {
    return streamFromProducer<string>(async (emit) => {
      throwIfAborted(options?.signal)

      // Load-on-demand recovery: a crash/restart respawns a bare worker ('idle').
      // Replay the last activation before generating. Done before runExclusive —
      // activate takes the same host mutex, so calling it inside would deadlock.
      if (host.phase === 'idle' && lastActivation) {
        const activated = await activate({ ...lastActivation, signal: options?.signal })
        // Forward the real failure code instead of a generic inference error.
        if (!activated.ok)
          throw new InferenceContractError(activated.error)
      }

      const notReadyError = new Error('web-rwkv: model not loaded. Call activate() first.')

      try {
        return await defaultPerfTracer.withMeasure('inference', 'web-rwkv-generate', () => host.runExclusive(async () => {
          throwIfAborted(options?.signal)
          if (!host.rpc || host.phase !== 'ready')
            throw notReadyError

          host.touch()
          host.setPhase('busy')
          console.info('[web-rwkv] inference starting')

          let text = ''
          // Two-tier inactivity timeout: a generous first-token budget (prompt
          // ingestion) then a tighter inter-token gap once the worker has proven alive.
          const idle = createIdleTimeout(GENERATE_FIRST_CHUNK_TIMEOUT, GENERATE_IDLE_TIMEOUT)
          try {
            await host.runOnGpu(MODEL_NAMES.WEB_RWKV, GPU_PRIORITY.LLM_GENERATE, options?.signal, async ({ slot, crashSignal }) => {
              const signals = [idle.signal, crashSignal]
              if (options?.signal)
                signals.push(options.signal)
              const stream = host.rpc!.generate(
                request,
                { signal: AbortSignal.any(signals) },
              )
              for await (const chunk of stream) {
                idle.reset()
                text += chunk.text
                console.info('[web-rwkv] inference token generated', chunk.text)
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
              throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
            }
            // Inactivity timeout: worker wedged → TimeoutError routes through restart.
            if (idle.signal.aborted)
              throw idle.signal.reason instanceof Error ? idle.signal.reason : new InferenceTimeoutError()
            throw error
          }
          finally {
            idle.clear()
          }

          host.setPhase('ready')
          console.info('[web-rwkv] inference done', { chars: text.length })
          host.recordSuccess()
          return text
        }), { promptChars: request.prompt.length })
      }
      catch (error) {
        // notReadyError and caller cancellation are request-level — don't tear the
        // worker down or trigger restart logic.
        if (error !== notReadyError && (error as Error)?.name !== 'AbortError')
          host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
        throw error
      }
    })
  }

  async function stateDelta(
    request: WebRwkvStateDeltaRequest,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<WebRwkvStateDeltaResult>> {
    const notReadyError = new Error('web-rwkv: model not loaded. Call activate() first.')

    try {
      throwIfAborted(options?.signal)
      const value = await host.runExclusive(async () => {
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError
        return host.rpc.stateDelta(request, { signal: options?.signal })
      })
      return { ok: true, value }
    }
    catch (error) {
      if (error !== notReadyError && (error as Error)?.name !== 'AbortError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error) }
    }
  }

  return {
    manifest: WEB_RWKV_ENGINE_MANIFEST,
    activate,
    generate,
    invoke: fromText(generate),
    stateDelta,
    terminate: () => host.terminate(),
    get loaded() { return loaded },
    get state() { return host.phase === 'busy' ? 'running' : host.phase },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let globalEngine: WebRwkvEngine | null = null
const singletonMutex = new Mutex()

/**
 * Get the global web-rwkv engine. Creates the worker on first use and re-creates
 * the engine if it has entered a terminal state, mirroring {@link getKokoroEngine}
 * / {@link getWhisperEngine}.
 */
export async function getWebRwkvEngine(): Promise<WebRwkvEngine> {
  return singletonMutex.runExclusive(async () => {
    if (
      !globalEngine
      || globalEngine.state === 'terminated'
      || globalEngine.state === 'error'
    ) {
      globalEngine?.terminate()
      globalEngine = createWebRwkvEngine()
    }
    return globalEngine
  })
}
