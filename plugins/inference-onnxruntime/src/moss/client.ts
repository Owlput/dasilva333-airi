/**
 * MOSS TTS (Nano) engine.
 *
 * Implements `ConvertEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * text plus a voice in, one WAV artifact out. The worker streams PCM pieces and
 * may emit freshly encoded reference codes; the engine accumulates the former
 * into one buffer, persists the latter as a cache for the next call, and
 * answers the contract with the single artifact.
 *
 * Unlike the other engines so far this one does not ride `GpuWorkerHost`: MOSS
 * runs on WASM under its own mutex, so there is no GPU slot to arbitrate and no
 * device loss to promote. The contract does not require the host — only that the
 * engine answers `activate` and its kind's call.
 */

import type {
  ContractResult,
  ConvertEngine,
  ConvertManifest,
  EngineActivationOptions,
  EngineActivationReport,
  EngineInvokeOptions,
} from '@proj-airi/inference-sdk/engine-contract'

import { defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { consumeLoadStream, mossGenerateEvent, mossLoadEvent, mossUnloadEvent } from '@proj-airi/inference-sdk/contract'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError } from '@proj-airi/inference-sdk/protocol'
import { createEngineWorker, removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'

/** The one model this engine ships, and the status id it reports under. */
export const MOSS_MODEL_ID = 'moss-tts-nano-100m'
const MOSS_STATUS_ID = 'moss-tts-nano'

/**
 * What a MOSS conversion reads: the sentence, the voice, and the codec/decoder
 * settings the provider exposes. Voice cloning arrives either as a conditioned
 * waveform (fresh) or as cached codes (a repeat voice), never both.
 */
export interface MossConvertInput {
  text: string
  voiceId: string
  cpuThreads: number
  attentionBackend: string
  samplingMode: string
  voiceCloneMaxTokens: number
  promptAudioWaveform?: Float32Array
  promptAudioChannels?: number
  promptAudioCodes?: number[][]
}

export interface MossEngine extends ConvertEngine<MossConvertInput, ArrayBuffer> {
  /** Load the resident weights (OPFS cache first, Hugging Face otherwise). */
  activate: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** Codec packing info reported by the worker after load. */
  readonly codecConfig: { sample_rate: number, channels: number } | null
}

/**
 * What MOSS declares before any of its code runs.
 *
 * `determinism` is `sampled`: the provider selects a `samplingMode`, so the same
 * sentence and voice may legitimately produce different audio and must never be
 * keyed into a result cache.
 */
export const MOSS_ENGINE_MANIFEST: ConvertManifest = {
  id: 'moss',
  kind: 'convert',
  name: 'MOSS TTS (Nano)',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'audio',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-onnxruntime/moss/worker.ts' },
  catalog: {
    models: [{ id: MOSS_MODEL_ID, label: 'MOSS TTS Nano (100M)' }],
  },
}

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

export function createMossEngine(): MossEngine {
  let state: MossEngine['state'] = 'idle'
  let codecConfig: { sample_rate: number, channels: number } | null = null

  function getRpc(w: Worker) {
    const { context } = createContext(w)
    return {
      load: defineStreamInvoke(context, mossLoadEvent),
      generate: defineStreamInvoke(context, mossGenerateEvent),
      unload: defineStreamInvoke(context, mossUnloadEvent),
    }
  }

  // The residency host, with its GPU half unused: MOSS runs on WASM under its own
  // thread budget, so nothing here allocates VRAM or takes the shared GPU slot. What
  // it does buy is supervision — lazy spawn, one owner for `terminate()`, crash
  // detection, restart backoff and the OOM-storm halt.
  //
  // TTL is off: this engine has no "unload the weights, keep the worker" op, and the
  // 100 MB model re-downloads from cache on every reload, so an idle eviction costs
  // far more than the idle heap it frees.
  const host = createGpuWorkerHost({
    modelId: MOSS_STATUS_ID,
    createWorker: () => {
      const worker = createEngineWorker('moss')
      // The host owns teardown; this listener exists only so the engine's own state
      // and the status sink still report a crash.
      worker.addEventListener('error', () => {
        state = 'error'
      })
      return worker
    },
    createRpc: getRpc,
    inactivityTtlMs: null,
    onTerminate: () => {
      state = 'terminated'
      removeInferenceStatus(MOSS_STATUS_ID)
    },
  })

  async function activate(options?: EngineActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    if (options?.model && options.model !== MOSS_MODEL_ID) {
      return {
        ok: false,
        error: {
          code: 'LOAD_FAILED',
          message: `unknown MOSS model '${options.model}'; this engine only ships '${MOSS_MODEL_ID}'`,
          recoverable: false,
        },
      }
    }

    try {
      await host.runExclusive(async () => {
        state = 'loading'
        updateInferenceStatus(MOSS_STATUS_ID, { state: 'downloading', device: 'wasm' })

        try {
          const rpc = host.ensure()
          const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined
          const stream = rpc.load(
            { device: 'wasm', dtype: 'fp32', hfToken },
            { signal: options?.signal },
          )

          const readyInfo = await consumeLoadStream(stream, (progress) => {
            updateInferenceStatus(MOSS_STATUS_ID, { progress })
            options?.onProgress?.(progress)
          }).catch((error) => {
            // Normalize caller-driven aborts so the caller sees CANCELLED.
            if (options?.signal?.aborted)
              throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
            throw error
          })

          const codec = (readyInfo?.metadata as any)?.codecConfig
          if (codec && typeof codec.sample_rate === 'number' && typeof codec.channels === 'number') {
            codecConfig = { sample_rate: codec.sample_rate, channels: codec.channels }
          }

          state = 'ready'
          updateInferenceStatus(MOSS_STATUS_ID, { state: 'ready' })
        }
        catch (error) {
          state = 'error'
          updateInferenceStatus(MOSS_STATUS_ID, { state: 'error' })
          throw error
        }
      })

      return { ok: true, value: { model: MOSS_MODEL_ID, details: { codec: codecConfig } } }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function convert(
    input: MossConvertInput,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<ArrayBuffer>> {
    try {
      const wav = await host.runExclusive(async () => {
        if (state !== 'ready')
          throw new Error('MOSS: model is not loaded. Call activate() first.')
        state = 'running'

        try {
          const rpc = host.ensure()
          const stream = rpc.generate(
            {
              text: input.text,
              voiceId: input.voiceId,
              cpuThreads: input.cpuThreads,
              attentionBackend: input.attentionBackend,
              samplingMode: input.samplingMode,
              voiceCloneMaxTokens: input.voiceCloneMaxTokens,
              promptAudioWaveform: input.promptAudioWaveform,
              promptAudioChannels: input.promptAudioChannels,
              promptAudioCodes: input.promptAudioCodes,
            },
            { signal: options?.signal },
          )

          const chunks: Float32Array[] = []
          let samplingRate = 16000
          let freshlyEncodedCodes: number[][] | undefined

          for await (const chunk of stream) {
            if (chunk.kind === 'prompt-audio-codes' && chunk.promptAudioCodes) {
              freshlyEncodedCodes = chunk.promptAudioCodes
              continue
            }
            if (chunk.samples) {
              chunks.push(chunk.samples)
              if (chunk.samplingRate)
                samplingRate = chunk.samplingRate
            }
          }

          // Persist freshly-encoded reference codes for subsequent cache hits (Phase B).
          if (freshlyEncodedCodes && freshlyEncodedCodes.length > 0) {
            try {
              const { default: localforage } = await import('localforage')
              const metaStore = localforage.createInstance({ name: 'moss-voice-profiles-metadata' })
              const existing = await metaStore.getItem<any>(input.voiceId)
              if (existing) {
                await metaStore.setItem(input.voiceId, { ...existing, promptAudioCodes: freshlyEncodedCodes })
              }
            }
            catch (err) {
              // Non-fatal: caching is an optimization only
              console.warn('[MossEngine] Failed to cache prompt_audio_codes:', err)
            }
          }

          if (chunks.length === 0)
            throw new Error('MOSS: generated audio stream was empty.')

          const samples = concatFloat32(chunks)
          const wav = encodeWav(samples, samplingRate)

          state = 'ready'
          return wav
        }
        catch (error) {
          // A caller cancellation is request-level: the worker and the loaded
          // model are intact, so return to 'ready' and report CANCELLED.
          state = 'ready'
          if (options?.signal?.aborted)
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          throw error
        }
      })

      return { ok: true, value: wav }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'inference') }
    }
  }

  function terminate(): void {
    host.terminate()
  }

  return {
    manifest: MOSS_ENGINE_MANIFEST,
    activate,
    convert,
    terminate,
    get state() { return state },
    get codecConfig() { return codecConfig },
  }
}
