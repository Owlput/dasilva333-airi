/**
 * Kokoro TTS engine.
 *
 * Implements `ConvertEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * text plus a voice in, one WAV artifact out. The worker streams synthesized
 * segments — the engine accumulates them into the single artifact the contract
 * promises, so a caller never assembles audio itself.
 *
 * The engine owns the Kokoro contract and the WAV encoding. It owns none of the
 * mechanics: `createGpuWorkerHost` handles worker lifecycle, device-loss
 * resilience and the OOM breaker, `gpu-executor` provides the GPU slot, and
 * `runtime.ts` supplies the worker URL and the status sink.
 */

import type {
  ContractResult,
  ConvertEngine,
  ConvertManifest,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
} from '@proj-airi/inference-sdk/engine-contract'

import type { KokoroVoiceKey, KokoroVoices } from './voices'

import { defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { MODEL_NAMES, TIMEOUTS } from '@proj-airi/inference-sdk/constants'
import { consumeLoadStream, createIdleTimeout, kokoroGenerateEvent, kokoroLoadEvent, signalWithTimeout } from '@proj-airi/inference-sdk/contract'
import { MODEL_VRAM_ESTIMATES } from '@proj-airi/inference-sdk/coordinator'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError, InferenceTimeoutError, throwIfAborted } from '@proj-airi/inference-sdk/protocol'
import { createEngineWorker, removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { defaultPerfTracer } from '@proj-airi/stage-shared'
import { Mutex } from 'async-mutex'

import { getDefaultKokoroModel, KOKORO_MODELS } from './models'
import { KOKORO_VOICES } from './voices'

/**
 * What a Kokoro conversion reads: the sentence and the voice that renders it.
 *
 * The voice is an `EngineSelectionDescriptor.id` from the manifest's catalog —
 * a trait vector bundled with the engine, not a loaded model parameter.
 */
export interface KokoroConvertInput {
  text: string
  voice: KokoroVoiceKey
}

/** The load this engine settled on, after device fallback and WASM promotion. */
export interface KokoroLoadedModel {
  /** The catalog id that was asked for (`KOKORO_MODELS[number].id`). */
  model: string
  /** The dtype handed to kokoro-js. */
  quantization: string
  /** The device actually used, which may differ from the one requested. */
  device: string
}

/**
 * Kokoro as the app sees it: the contract members plus the engine-specific
 * state a TTS consumer needs (loaded voices, lifecycle phase, device losses).
 */
export interface KokoroEngine extends ConvertEngine<KokoroConvertInput, ArrayBuffer> {
  /** Load (or replace) the resident model. `model` is a catalog id. */
  activate: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Voices of the loaded model, or the static catalog before any load. */
  getVoices: () => KokoroVoices
  /** The load this engine settled on, or null before the first successful one. */
  readonly loaded: KokoroLoadedModel | null
  /** Lifecycle phase; `busy` is reported as `running`. */
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** WebGPU device-loss events observed by this engine. */
  readonly deviceLossCount: number
  /** Release weights, keeping the worker for a later re-activation. */
  unload: () => Promise<ContractResult<void>>
}

/**
 * What Kokoro declares before any of its code runs.
 *
 * `shape` is `unary` even though the worker streams segments: the contract's
 * answer is one artifact, and the stream is how the engine builds it. The
 * catalog is static — the voices ship with kokoro-js and the quantizations are
 * fixed — so a UI can list both without downloading a weight.
 */
export const KOKORO_ENGINE_MANIFEST: ConvertManifest = {
  id: 'kokoro',
  kind: 'convert',
  name: 'Kokoro TTS',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'audio',
  shape: 'unary',
  residency: 'resident',
  determinism: 'deterministic',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-kokoro/kokoro/worker.ts' },
  catalog: {
    models: KOKORO_MODELS.map(model => ({
      id: model.id,
      label: model.name,
      meta: { quantization: model.quantization, platform: model.platform },
    })),
    selections: Object.entries(KOKORO_VOICES).map(([id, voice]) => ({
      id,
      label: voice.name,
      group: voice.language,
    })),
  },
}

const LOAD_MODEL_TIMEOUT = TIMEOUTS.KOKORO_LOAD
const GENERATE_FIRST_CHUNK_TIMEOUT = TIMEOUTS.KOKORO_GENERATE_FIRST_CHUNK
const GENERATE_IDLE_TIMEOUT = TIMEOUTS.KOKORO_GENERATE_IDLE
const GENERATE_IDLE_TIMEOUT_WASM = TIMEOUTS.KOKORO_GENERATE_IDLE_WASM

/**
 * Encode raw PCM Float32Array samples into a WAV ArrayBuffer.
 * This runs on the main thread — intentionally lightweight (just header + int16 conversion).
 */
function encodeWav(samples: Float32Array, sampleRate: number, numChannels = 1): ArrayBuffer {
  const bitsPerSample = 16
  const bytesPerSample = bitsPerSample / 8
  const dataLength = samples.length * bytesPerSample
  const headerLength = 44
  const buffer = new ArrayBuffer(headerLength + dataLength)
  const view = new DataView(buffer)

  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  writeString(view, 8, 'WAVE')

  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true)
  view.setUint16(32, numChannels * bytesPerSample, true)
  view.setUint16(34, bitsPerSample, true)

  writeString(view, 36, 'data')
  view.setUint32(40, dataLength, true)

  const output = new Int16Array(buffer, headerLength)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    output[i] = s < 0 ? s * 0x8000 : s * 0x7FFF
  }

  return buffer
}

function writeString(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i))
  }
}

function concatFloat32(parts: Float32Array[]): Float32Array {
  if (parts.length === 1)
    return parts[0]
  let total = 0
  for (const part of parts)
    total += part.length
  const out = new Float32Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * Pick the catalog entry to load: the one asked for, or the engine's default for
 * this device. Returns undefined only for an unknown id, which the caller refuses.
 */
function resolveModel(modelId: string | undefined) {
  if (modelId)
    return KOKORO_MODELS.find(model => model.id === modelId)
  const preferred = getDefaultKokoroModel(null)
  return KOKORO_MODELS.find(model => model.id === preferred) ?? KOKORO_MODELS[0]
}

/**
 * Bind the Eventa invoke clients to a freshly created worker. Returns the
 * load and generate (both server-streaming) callables; the rpc type is
 * inferred so call sites stay aligned with the library's option shapes.
 */
function createKokoroRpc(worker: Worker) {
  const { context } = createContext(worker)
  return {
    load: defineStreamInvoke(context, kokoroLoadEvent),
    generate: defineStreamInvoke(context, kokoroGenerateEvent),
  }
}

type KokoroRpc = ReturnType<typeof createKokoroRpc>

export function createKokoroEngine(): KokoroEngine {
  let voices: KokoroVoices | null = null
  let currentModelStatusId: string | null = null
  // Records the load this engine settled on, after fallback / WASM promotion.
  // Engine-owned; the host has no notion of Kokoro's manifest shape.
  let loaded: KokoroLoadedModel | null = null
  // The last successful activation, replayed by convert()'s load-on-demand guard
  // after a crash/wedge restart left the worker bare. Holds the catalog id, not
  // the resolved device, so a replay re-runs WASM promotion the same way.
  let lastActivation: { model: string } | null = null

  const host = createGpuWorkerHost<KokoroRpc>({
    // Telemetry id follows the active quantization once loaded, like the status id.
    modelId: () => currentModelStatusId ?? MODEL_NAMES.KOKORO,
    createWorker: () => createEngineWorker('kokoro'),
    createRpc: createKokoroRpc,
    onTerminate: () => {
      if (currentModelStatusId)
        removeInferenceStatus(currentModelStatusId)
      voices = null
    },
  })

  async function activate(options?: EngineActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    const definition = resolveModel(options?.model)
    if (!definition) {
      return {
        ok: false,
        error: {
          code: 'LOAD_FAILED',
          message: `unknown Kokoro model '${options?.model}'; known: ${KOKORO_MODELS.map(model => model.id).join(', ')}`,
          recoverable: false,
        },
      }
    }

    // NOTICE: Proactive WASM promotion. If this engine has suffered repeated
    // WebGPU device-loss events, webgpu is unreliable on this device and we
    // should not keep retrying. The worker's per-load dtype/device fallback
    // chain handles transient failures; this guard handles persistent ones.
    const effectiveDevice = host.promoteDevice(definition.platform)

    try {
      throwIfAborted(options?.signal)

      const result = await defaultPerfTracer.withMeasure('inference', 'kokoro-load-model', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        host.setPhase('loading')
        const modelStatusId = `kokoro-${definition.quantization}`

        if (currentModelStatusId && currentModelStatusId !== modelStatusId)
          removeInferenceStatus(currentModelStatusId)
        currentModelStatusId = modelStatusId

        updateInferenceStatus(modelStatusId, { state: 'downloading', device: effectiveDevice as any })

        // Spawn the worker before entering the GPU slot (eager, matching the
        // pre-host engine): device-loss telemetry must work for a load that is
        // merely queued in the executor, before its work callback ever runs.
        const rpc = host.ensure()

        return host.runOnGpu(modelStatusId, GPU_PRIORITY.TTS_LOAD, options?.signal, async ({ crashSignal }) => {
          throwIfAborted(options?.signal)

          const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined
          const stream = rpc.load(
            { device: effectiveDevice as any, dtype: definition.quantization, hfToken },
            { signal: AbortSignal.any([signalWithTimeout(options?.signal, LOAD_MODEL_TIMEOUT), crashSignal]) },
          )

          const info = await consumeLoadStream(stream, (progress) => {
            updateInferenceStatus(modelStatusId, { progress })
            options?.onProgress?.(progress)
          }).catch((error) => {
            // Normalize caller-driven aborts to InferenceAbortError so the outer
            // catch (and callers) see it as CANCELLED.
            if (options?.signal?.aborted)
              throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
            throw error
          })

          voices = (info.metadata?.voices as KokoroVoices) ?? null

          const estimateKey = `kokoro-${definition.quantization}`
          const estimated = MODEL_VRAM_ESTIMATES[estimateKey] ?? 165 * 1024 * 1024
          host.allocate(`kokoro-${definition.quantization}`, estimated)

          // Record what is resident so consumers can inspect how device selection
          // resolved after fallback / WASM promotion.
          loaded = { model: definition.id, quantization: definition.quantization, device: info.device }
          // Remember the request so the host's reload hook can replay it after a
          // restart. The device is re-derived from the catalog id on replay.
          lastActivation = { model: definition.id }

          host.setPhase('ready')
          updateInferenceStatus(modelStatusId, { state: 'ready', device: info.device as any })
          host.recordSuccess()
          if (!voices)
            throw new Error('Kokoro worker did not return voice metadata')
          return loaded
        })
      }), { quantization: definition.quantization, device: effectiveDevice })

      return {
        ok: true,
        value: {
          model: result.model,
          details: { quantization: result.quantization, device: result.device },
        },
      }
    }
    catch (error) {
      // Cancellation is not a worker failure and must not trigger restart logic.
      if ((error as Error)?.name !== 'AbortError')
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function convert(
    input: KokoroConvertInput,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<ArrayBuffer>> {
    const { text, voice } = input

    // Load-on-demand recovery: a wedge/crash restart respawns a bare worker
    // ('idle'). Rather than eagerly reloading the model (kokoro stays warm via
    // the startup preload, not here), re-acquire it on the next convert by
    // replaying the last activation. Done before runExclusive — activate takes
    // the same host mutex, so calling it inside this runExclusive would deadlock.
    if (host.phase === 'idle' && lastActivation) {
      const activated = await activate({ model: lastActivation.model, signal: options?.signal })
      if (!activated.ok)
        return activated
    }

    const notReadyError = new Error('Model not loaded. Call activate() first.')
    // A completed stream that produced no audio is a content-level failure, not
    // a worker death (see the guard below). Sentinel so the outer catch routes
    // it like notReadyError — a failure result without tearing the worker down.
    const emptyAudioError = new Error('inference: kokoro generate stream ended without audio')

    try {
      throwIfAborted(options?.signal)

      const buffer = await defaultPerfTracer.withMeasure('inference', 'kokoro-generate', () => host.runExclusive(async () => {
        throwIfAborted(options?.signal)
        if (!host.rpc || host.phase !== 'ready')
          throw notReadyError

        host.touch()
        host.setPhase('busy')

        const chunks: Float32Array[] = []
        let samplingRate = 0
        // Two-tier inactivity timeout: a generous first-segment budget (warmup +
        // first sentence, slow on fp32) then a tighter inter-segment gap once the
        // stream is flowing.
        const isWasm = !loaded || loaded.device === 'wasm' || loaded.device === 'cpu'
        const idleTimeout = isWasm ? GENERATE_IDLE_TIMEOUT_WASM : GENERATE_IDLE_TIMEOUT
        const idle = createIdleTimeout(GENERATE_FIRST_CHUNK_TIMEOUT, idleTimeout)
        try {
          // `crashSignal` ends the stream on worker death so the slot frees
          // immediately; see {@link GpuWorkerHost.runOnGpu}.
          await host.runOnGpu(MODEL_NAMES.KOKORO, GPU_PRIORITY.TTS_GENERATE, options?.signal, async ({ slot, crashSignal }) => {
            const signals = [idle.signal, crashSignal]
            if (options?.signal)
              signals.push(options.signal)
            const stream = host.rpc!.generate(
              { text, voice },
              { signal: AbortSignal.any(signals) },
            )
            for await (const chunk of stream) {
              idle.reset()
              chunks.push(chunk.samples)
              samplingRate = chunk.samplingRate
              // Cooperative preemption point between synthesized segments.
              await slot.yield()
            }
          })
        }
        catch (error) {
          // A caller cancellation is request-level, not a worker death: restore
          // 'ready' (the worker and loaded model are intact) and surface
          // AbortError, which the outer catch exempts from restart logic. Checked
          // first so cancelling a wedged worker never restarts it.
          if (options?.signal?.aborted) {
            host.setPhase('ready')
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          }
          // Inactivity timeout: the worker is wedged. Surface a TimeoutError so the
          // outer catch routes it through host.handleWorkerError (restart). Genuine
          // worker crashes also fall through to the outer catch.
          if (idle.signal.aborted)
            throw idle.signal.reason instanceof Error ? idle.signal.reason : new InferenceTimeoutError()
          throw error
        }
        finally {
          idle.clear()
        }

        // NOTICE: A completed stream with no audio segments is a dropped result,
        // not a valid empty waveform — `samplingRate` would still be 0 and
        // encodeWav would emit a malformed WAV header. The pre-streaming unary
        // path always returned a sampled buffer; surface the failure instead.
        // The worker and loaded model are intact, so restore 'ready' and fail at
        // the request level (mirrors whisper's terminal-result guard) rather than
        // routing through handleWorkerError and tearing the worker down.
        if (chunks.length === 0) {
          host.setPhase('ready')
          throw emptyAudioError
        }

        host.setPhase('ready')
        host.recordSuccess()
        return encodeWav(concatFloat32(chunks), samplingRate)
      }), { text: text.slice(0, 50), voice })

      return { ok: true, value: buffer }
    }
    catch (error) {
      // notReadyError, an empty-audio result, and caller cancellation
      // (AbortError) are request-level and must not tear the worker down or
      // trigger restart logic — mirrors activate's guard above.
      const requestLevel = error === notReadyError
        || error === emptyAudioError
        || (error as Error)?.name === 'AbortError'
      if (!requestLevel)
        host.handleWorkerError(error instanceof Error ? error : new Error(String(error)))
      return { ok: false, error: toContractFailure(error, 'inference') }
    }
  }

  function getVoices(): KokoroVoices {
    return voices ?? (KOKORO_VOICES as unknown as KokoroVoices)
  }

  async function unload(): Promise<ContractResult<void>> {
    // Best-effort by design: `unloadWorker` defers while a call holds the lock and
    // never throws, so there is no failure to report to the caller.
    await host.unloadWorker()
    return { ok: true, value: undefined }
  }

  return {
    manifest: KOKORO_ENGINE_MANIFEST,
    activate,
    convert,
    unload,
    getVoices,
    terminate: host.terminate,
    get loaded() { return loaded },
    get state() { return host.phase === 'busy' ? 'running' : host.phase },
    get deviceLossCount() { return host.deviceLossCount },
  }
}

let globalEngine: KokoroEngine | null = null
const singletonMutex = new Mutex()

/**
 * Get the global Kokoro engine.
 * Creates and starts the worker on first call.
 * Automatically re-creates the engine if it has entered a terminal state
 * ('terminated' or 'error' after max restarts exhausted).
 */
export async function getKokoroEngine(): Promise<KokoroEngine> {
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
      globalEngine = createKokoroEngine()
    }
    return globalEngine
  })
}
