/**
 * Whisper ASR engine.
 *
 * Implements `ConvertEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * one audio clip in, one transcript out. The worker streams per-token progress
 * while transcribing; the engine turns that into the single artifact the
 * contract promises and re-emits the same progress as `WhisperEvent`s for
 * streaming UI, which is a UI concern the contract deliberately does not carry.
 *
 * The engine owns the Whisper contract, the transcribe stream shape and the
 * event emission. Worker lifecycle, device-loss resilience and the GPU slot
 * belong to the host (`createGpuWorkerHost`, `gpu-executor`), and the worker URL
 * to the app's injected runtime.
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
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'

import { defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { errorMessageFrom } from '@moeru/std'
import { getModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { MODEL_NAMES, TIMEOUTS, WHISPER_MODELS } from '@proj-airi/inference-sdk/constants'
import { consumeLoadStream, createIdleTimeout, signalWithTimeout, whisperLoadEvent, whisperTranscribeEvent } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { classifyError, InferenceAbortError, InferenceTimeoutError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'
import { Mutex } from 'async-mutex'

/**
 * Drop every cached Whisper shard except the one just loaded.
 *
 * The store is the host's — which entries exist is its business — but *which of
 * them to keep* is this engine's policy, so it is stated here as a predicate
 * rather than as a cache name the SDK would have to know.
 */
async function evictOtherWhisperShards(keepModelId: string): Promise<void> {
  await getModelStore('transformers')
    ?.clear(url => url.includes('whisper') && !url.includes(keepModelId))
}

export type WhisperState
  = | 'idle'
    | 'loading'
    | 'ready'
    | 'transcribing'
    | 'error'
    | 'terminated'

/** What a Whisper conversion reads: the clip (by reference or as PCM) and its language. */
export interface WhisperTranscribeInput {
  /** Audio URL / data URL, when the worker should fetch it itself. */
  audio?: string
  /** 16 kHz mono PCM, when the caller already decoded it. */
  audioFloat32?: Float32Array
  /** ISO 639-1 language code, or `'auto'` when the worker should detect it. */
  language: string
}

/** The load this engine settled on. */
export interface WhisperLoadedModel {
  /** Hugging Face repo the worker loaded. */
  model?: string
  /** Device the worker actually used, post-fallback. */
  device: string
}

/**
 * Activation for Whisper, which can reload the same model on request.
 *
 * `force` reloads even when the requested model is already resident — the
 * settings page's "re-download" and the v2 onboarding's "verify the cache"
 * both need it, and neither can express it by naming a different model.
 */
export interface WhisperActivationOptions extends EngineActivationOptions {
  force?: boolean
}

/**
 * Unified message events for Whisper, based on protocol.ts types.
 * These replace the old status-based MessageEvents.
 */
export type WhisperEvent
  = | { type: 'progress', payload: ProgressPayload & Record<string, unknown> }
    | { type: 'model-ready' }
    | { type: 'inference-result', output: { text: string[] } }
    | { type: 'error', payload: { code: string, message: string } }

export interface WhisperEngine extends ConvertEngine<WhisperTranscribeInput, string> {
  /** The same answer as `convert`, as the one stream every engine answers. */
  invoke: (input: WhisperTranscribeInput, options?: EngineInvokeOptions) => EngineStream<'text'>
  /** Load (or replace, or force-reload) the resident model. `model` is a Hugging Face repo. */
  activate: (options?: WhisperActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Subscribe to unified protocol events for streaming UI updates. Returns an unsubscribe function. */
  onMessage: (handler: (event: WhisperEvent) => void) => () => void
  /** The load this engine settled on, or null before the first successful one. */
  readonly loaded: WhisperLoadedModel | null
  /** Lifecycle phase; `busy` is reported as `transcribing`. */
  readonly state: WhisperState
  /** WebGPU device-loss events observed by this engine. */
  readonly deviceLossCount: number
}

/**
 * What Whisper declares before any of its code runs.
 *
 * `catalog.models` is the offered list, not a closed set: the worker takes any
 * Hugging Face Whisper repo, so the app can point it at a custom conversion.
 */
export const WHISPER_ENGINE_MANIFEST: ConvertManifest = {
  id: 'whisper',
  kind: 'convert',
  name: 'Whisper ASR',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['audio'],
  writes: 'text',
  shape: 'unary',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-transformers/whisper/worker.ts' },
  catalog: {
    models: WHISPER_MODELS.map(model => ({
      id: model.id,
      label: model.name,
      meta: { downloadBytes: model.downloadBytes, vramBytes: model.vramBytes, description: model.description },
    })),
  },
}

const LOAD_TIMEOUT = TIMEOUTS.WHISPER_LOAD
const TRANSCRIBE_FIRST_CHUNK_TIMEOUT = TIMEOUTS.WHISPER_TRANSCRIBE_FIRST_CHUNK
const TRANSCRIBE_IDLE_TIMEOUT = TIMEOUTS.WHISPER_TRANSCRIBE_IDLE

/**
 * Bind the Eventa invoke clients to a freshly created worker. Returns the
 * load and transcribe (both server-streaming) callables; the rpc type is
 * inferred so call sites stay aligned with the library's option shapes.
 */
function createWhisperRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, whisperLoadEvent),
    transcribe: defineStreamInvoke(context, whisperTranscribeEvent),
  }
}

type WhisperRpc = ReturnType<typeof createWhisperRpc>

/**
 * Create a Whisper engine.
 *
 * @param workerUrl - Override the worker entry (used by tests). Omit in
 *   production so the worker comes from the host's configured factory
 *   (`new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })` in `../runtime`), which is where the
 *   bundled worker entry point lives.
 */
export function createWhisperEngine(workerUrl?: string | URL): WhisperEngine {
  const messageHandlers = new Set<(event: WhisperEvent) => void>()
  // What this engine last loaded, after any device fallback. Engine-owned: the
  // host has no notion of Whisper's manifest shape.
  let loaded: WhisperLoadedModel | null = null

  function emit(event: WhisperEvent): void {
    for (const handler of messageHandlers) handler(event)
  }

  const host = createGpuWorkerHost<WhisperRpc>({
    modelId: MODEL_NAMES.WHISPER,
    createWorker: () => workerUrl != null
      ? new Worker(workerUrl, { type: 'module' })
      : new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    createRpc: createWhisperRpc,
    onTerminate: () => {
      removeInferenceStatus(MODEL_NAMES.WHISPER)
      messageHandlers.clear()
    },
  })

  async function activate(options?: WhisperActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    const isModelSwitch = !!(loaded?.model && options?.model && loaded.model !== options.model)
    const isForced = !!options?.force

    // When switching models or forced reload, invalidate the previous snapshot so
    // we reset the worker and ensure 100% of the old VRAM is released by the GPU.
    if (isModelSwitch || isForced)
      loaded = null

    // NOTICE: Proactive WASM promotion after repeated device-loss events.
    const requestedDevice = host.promoteDevice('webgpu')

    try {
      throwIfAborted(options?.signal)

      await host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        host.setPhase('loading')
        updateInferenceStatus(MODEL_NAMES.WHISPER, { state: 'downloading', device: requestedDevice as any })

        return host.runOnGpu(MODEL_NAMES.WHISPER, GPU_PRIORITY.STT_LOAD, options?.signal, async ({ crashSignal }) => {
          throwIfAborted(options?.signal)
          const rpc = (isModelSwitch || isForced) ? host.reset() : host.ensure()

          const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined
          const stream = rpc.load(
            { device: requestedDevice, model: options?.model, hfToken },
            { signal: AbortSignal.any([signalWithTimeout(options?.signal, LOAD_TIMEOUT), crashSignal]) },
          )

          let info
          try {
            info = await consumeLoadStream(stream, (progress) => {
              updateInferenceStatus(MODEL_NAMES.WHISPER, { progress })
              // Spread to satisfy the WhisperEvent progress variant's
              // `ProgressPayload & Record<string, unknown>` (load progress carries
              // no extras; transcribe progress rides the extras on the contract item).
              emit({ type: 'progress', payload: { ...progress } })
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
            updateInferenceStatus(MODEL_NAMES.WHISPER, { state: 'error' })
            if ((error as Error)?.name !== 'AbortError')
              emit({ type: 'error', payload: { code: classifyError(error, 'load'), message: errorMessageFrom(error) ?? 'Whisper load failed' } })
            throw error
          }

          host.allocate(MODEL_NAMES.WHISPER, MODEL_VRAM_ESTIMATES[MODEL_NAMES.WHISPER] ?? 800 * 1024 * 1024)

          // The worker echoes the model it actually loaded back via metadata.
          const loadedModel = (info.metadata?.model as string | undefined) || options?.model
          loaded = { device: info.device, model: loadedModel }
          host.setPhase('ready')
          updateInferenceStatus(MODEL_NAMES.WHISPER, { state: 'ready', device: info.device as any })
          emit({ type: 'model-ready' })
          host.recordSuccess()

          // Enforce a single active Whisper model shard in the host's cache.
          if (loadedModel)
            void evictOtherWhisperShards(loadedModel)
        })
      })

      return { ok: true, value: { model: loaded?.model, details: { device: loaded?.device } } }
    }
    catch (error) {
      // Cancellation is not a worker failure and must not trigger restart logic.
      if ((error as Error)?.name !== 'AbortError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function convert(
    input: WhisperTranscribeInput,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<string>> {
    const notReadyError = new Error('Model not loaded. Call activate() first.')

    // Load-on-demand recovery: a wedge/crash restart respawns a bare worker
    // ('idle'). Whisper is loaded lazily by design (~800 MB, never preloaded),
    // so recover the same way — re-acquire the model on the next transcribe
    // rather than eagerly after the restart. Done before runExclusive —
    // activate() takes the same host mutex, so calling it inside would deadlock.
    // Replay the model that was loaded so recovery restores the user's selected
    // size, not the default.
    if (host.phase === 'idle' && loaded) {
      const activated = await activate({ signal: options?.signal, model: loaded.model })
      if (!activated.ok)
        return activated
    }

    try {
      throwIfAborted(options?.signal)

      const output = await defaultPerfTracer.withMeasure('inference', 'whisper-transcribe', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError

        host.setPhase('busy')

        // Two-tier inactivity timeout: a generous first-output budget (encode +
        // first token) then a tighter inter-token gap once the worker has proven
        // alive. A wedged worker is restarted (via the catch below); a
        // long-but-progressing transcription resets it on each streamed item.
        const idle = createIdleTimeout(TRANSCRIBE_FIRST_CHUNK_TIMEOUT, TRANSCRIBE_IDLE_TIMEOUT)

        // The stream holds the GPU slot for the whole transcription, yielding it
        // between progress chunks so a higher-priority op (e.g. a queued TTS
        // generate) can preempt. `crashSignal` ends the stream on worker death so
        // the slot frees immediately instead of stalling it.
        let text: string[] = []
        try {
          text = await host.runOnGpu(MODEL_NAMES.WHISPER, GPU_PRIORITY.STT_TRANSCRIBE, options?.signal, async ({ slot, crashSignal }) => {
            const signals = [idle.signal, crashSignal]
            if (options?.signal)
              signals.push(options.signal)
            const stream = host.rpc!.transcribe(
              {
                audio: input.audio,
                audioFloat32: input.audioFloat32,
                language: input.language,
              },
              { signal: AbortSignal.any(signals) },
            )

            let collected: string[] = []
            let sawResult = false
            for await (const item of stream) {
              idle.reset()
              if (item.kind === 'progress') {
                emit({ type: 'progress', payload: item.payload })
                // Cooperative preemption point: between per-token chunks, let a
                // higher-priority unit (e.g. a queued TTS generate) take the GPU.
                await slot.yield()
              }
              else {
                collected = item.text
                sawResult = true
              }
            }

            // NOTICE: The transcribe contract guarantees exactly one terminal
            // `result` item (see WhisperTranscribeItem in contract.ts). If the
            // stream closes without it (worker-side cancel/early return, transport
            // close), an empty `text` is a dropped result, NOT a valid blank
            // transcription — resolving with '' would hide the failure. The
            // pre-Eventa engine rejected/timed out in this case rather than
            // returning empty text. Mirrors consumeLoadStream's `ready` check.
            if (!sawResult)
              throw new Error('inference: whisper transcribe stream ended without a result')

            return collected
          })
        }
        catch (error) {
          // Match the pre-Eventa engine: any transcribe failure leaves the engine
          // in 'error' until the next activate(). A worker crash is handled
          // separately by the host's native 'error' listener.
          host.setPhase('error')
          // Caller cancellation is request-level: surface AbortError and do not
          // restart (the catch below restarts only on a wedge). Checked first so
          // cancelling a wedged worker never restarts it.
          if (options?.signal?.aborted)
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          // Inactivity timeout: worker presumed wedged. Surface a TimeoutError so
          // the catch below routes it through host.handleWorkerError (restart).
          if (idle.signal.aborted) {
            const timeoutError = idle.signal.reason instanceof Error ? idle.signal.reason : new InferenceTimeoutError()
            emit({ type: 'error', payload: { code: 'TIMEOUT', message: errorMessageFrom(timeoutError) ?? 'Whisper transcribe timed out' } })
            throw timeoutError
          }
          emit({ type: 'error', payload: { code: classifyError(error, 'inference'), message: errorMessageFrom(error) ?? 'Whisper transcribe failed' } })
          throw error
        }
        finally {
          idle.clear()
        }

        const first = text[0] ?? ''
        emit({ type: 'inference-result', output: { text } })
        host.setPhase('ready')
        host.recordSuccess()
        return first
      }), { language: input.language })

      return { ok: true, value: output }
    }
    catch (error) {
      // Only an inactivity timeout restarts the worker (presumed wedged). Caller
      // aborts and other transcribe failures leave the engine in 'error' for the
      // next activate(), matching whisper's pre-existing recovery model.
      if ((error as Error)?.name === 'TimeoutError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'inference') }
    }
  }

  function onMessage(handler: (event: WhisperEvent) => void): () => void {
    messageHandlers.add(handler)
    return () => messageHandlers.delete(handler)
  }

  return {
    manifest: WHISPER_ENGINE_MANIFEST,
    activate,
    convert,
    invoke: unary<'text', WhisperTranscribeInput, string>(convert),
    terminate: host.terminate,
    onMessage,
    get loaded() { return loaded },
    get state() { return host.phase === 'busy' ? 'transcribing' : host.phase },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let globalEngine: WhisperEngine | null = null
const singletonMutex = new Mutex()

/**
 * Get the global Whisper engine, bound to the bundled worker.
 *
 * Creates and starts the worker on first call. Automatically re-creates the
 * engine if it has entered a terminal state ('terminated' or 'error' after max
 * restarts exhausted), mirroring {@link getKokoroEngine}.
 */
export async function getWhisperEngine(): Promise<WhisperEngine> {
  return singletonMutex.runExclusive(async () => {
    if (
      !globalEngine
      || globalEngine.state === 'terminated'
      || globalEngine.state === 'error'
    ) {
      // Dispose the dead instance before replacing it: terminate() cancels any
      // pending restart timer so the discarded engine can't spawn an orphan
      // worker after we drop our reference to it.
      globalEngine?.terminate()
      globalEngine = createWhisperEngine()
    }
    return globalEngine
  })
}
