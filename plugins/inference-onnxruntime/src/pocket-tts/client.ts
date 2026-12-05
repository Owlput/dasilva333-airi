/**
 * Kyutai Pocket TTS engine.
 *
 * Implements `ConvertEngine` from `@proj-airi/inference-sdk/engine-contract`:
 * text plus a voice in, one WAV artifact out. The worker streams PCM and may
 * emit a freshly encoded voice embedding; the engine accumulates the first into
 * one buffer, persists the second, and answers the contract with the artifact.
 *
 * Like MOSS, this one does not ride `GpuWorkerHost` — Pocket TTS runs on WASM
 * under its own mutex — and the contract does not require it: an engine answers
 * `activate` and its kind's call, whatever it uses to stay alive.
 */

import type { PocketTtsVoiceEmbedding } from '@proj-airi/inference-sdk/contract'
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
import { consumeLoadStream, pocketTtsGenerateEvent, pocketTtsLoadEvent } from '@proj-airi/inference-sdk/contract'
import { INFERENCE_ENGINE_CONTRACT_VERSION, toContractFailure } from '@proj-airi/inference-sdk/engine-contract'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError } from '@proj-airi/inference-sdk/protocol'
import { createEngineWorker, removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { Mutex } from 'async-mutex'

const POCKET_STATUS_ID = 'pocket-tts-local'
/** The bundle a caller gets when it does not name one. */
export const POCKET_TTS_DEFAULT_MODEL = 'english_2026-04'

/**
 * What a Pocket TTS conversion reads: the sentence, the voice, and the codec
 * conditioning. A cloned voice arrives either as a conditioned waveform (fresh)
 * or as a cached embedding (a repeat voice), never both.
 */
export interface PocketTtsConvertInput {
  text: string
  voiceId: string
  /** Language bundle; overrides the engine's activated language for this call. */
  language?: string
  cpuThreads?: number
  promptAudioWaveform?: Float32Array
  promptAudioChannels?: number
  promptVoiceEmbedding?: PocketTtsVoiceEmbedding
  predefinedVoiceName?: string
}

export interface PocketTtsEngine extends ConvertEngine<PocketTtsConvertInput, ArrayBuffer> {
  /** Load the weights for `model` (a language bundle); defaults to English. */
  activate: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** Codec packing info reported by the worker after load. */
  readonly codecConfig: { sample_rate: number, channels: number } | null
}

/**
 * What Pocket TTS declares before any of its code runs.
 *
 * `catalog.models` are the language bundles this build ships. The list is not
 * closed: the worker takes any bundle folder the caller names (it normalizes
 * aliases like `english` to `english_2026-04`), so an unlisted one is a custom
 * bundle rather than a mistake.
 *
 * `determinism` is `sampled`: the codec decoder samples, so the same sentence
 * and voice may legitimately differ and must never be keyed into a result cache.
 */
export const POCKET_TTS_ENGINE_MANIFEST: ConvertManifest = {
  id: 'pocket-tts',
  kind: 'convert',
  name: 'Pocket TTS',
  engineVersion: '0.1.0',
  contractVersion: INFERENCE_ENGINE_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'audio',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
  entry: { worker: '@proj-airi/inference-onnxruntime/pocket-tts/worker.ts' },
  catalog: {
    models: [
      { id: 'english_2026-04', label: 'English (2026-04)' },
      { id: 'french_24l', label: 'French' },
      { id: 'spanish_24l', label: 'Spanish' },
      { id: 'german_24l', label: 'German' },
      { id: 'portuguese_24l', label: 'Portuguese' },
      { id: 'italian_24l', label: 'Italian' },
    ],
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

export function createPocketTtsEngine(): PocketTtsEngine {
  let state: PocketTtsEngine['state'] = 'idle'
  let codecConfig: { sample_rate: number, channels: number } | null = null
  // Which language bundle is resident. Adapter-owned; the worker keeps its own
  // copy, but only this side can answer "is the requested bundle the loaded one".
  let loadedLanguage: string | null = null
  const mutex = new Mutex()

  // The residency host, GPU half unused: Pocket TTS is WASM with its own thread
  // budget. It owns spawn, teardown, crash detection, restart backoff and the
  // OOM-storm halt; the engine keeps its own lock because its critical sections span
  // status transitions the host knows nothing about. TTL is off — there is no
  // unload-the-weights op here, so an idle eviction would only cost a re-download.
  const host = createGpuWorkerHost({
    modelId: POCKET_STATUS_ID,
    createWorker: () => {
      const worker = createEngineWorker('pocket-tts')
      worker.addEventListener('error', () => {
        state = 'error'
      })
      return worker
    },
    createRpc: worker => ({ worker }),
    inactivityTtlMs: null,
    onTerminate: () => {
      codecConfig = null
      loadedLanguage = null
      removeInferenceStatus(POCKET_STATUS_ID)
    },
  })

  async function doLoadModel(language: string, options?: EngineActivationOptions): Promise<void> {
    state = 'loading'
    updateInferenceStatus(POCKET_STATUS_ID, {
      state: 'downloading',
      device: 'wasm',
      progress: { phase: 'download', percent: 0 },
    })

    const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined
    const w = host.ensure().worker
    const { context } = createContext(w)
    const invokeLoad = defineStreamInvoke(context, pocketTtsLoadEvent)

    const stream = invokeLoad(
      { device: 'wasm', language, hfToken },
      { signal: options?.signal },
    )

    const readyInfo = await consumeLoadStream(stream, (progress) => {
      updateInferenceStatus(POCKET_STATUS_ID, { progress })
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

    loadedLanguage = language
    state = 'ready'
    updateInferenceStatus(POCKET_STATUS_ID, { state: 'ready' })
  }

  async function activate(options?: EngineActivationOptions): Promise<ContractResult<EngineActivationReport>> {
    const language = options?.model ?? POCKET_TTS_DEFAULT_MODEL

    // Re-activating the bundle that is already resident is a no-op, so a caller
    // may ask unconditionally before speaking.
    if (state === 'ready' && loadedLanguage === language) {
      options?.onProgress?.({ phase: 'download', percent: 100 })
      return { ok: true, value: { model: language } }
    }

    try {
      const release = await mutex.acquire()
      try {
        // Another caller may have loaded it while this one waited on the lock.
        if (state !== 'ready' || loadedLanguage !== language)
          await doLoadModel(language, options)
      }
      catch (err) {
        state = 'error'
        updateInferenceStatus(POCKET_STATUS_ID, { state: 'error' })
        throw err
      }
      finally {
        release()
      }

      return { ok: true, value: { model: language, details: { codec: codecConfig } } }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'load') }
    }
  }

  async function convert(
    input: PocketTtsConvertInput,
    options?: EngineInvokeOptions,
  ): Promise<ContractResult<ArrayBuffer>> {
    const language = input.language ?? loadedLanguage ?? POCKET_TTS_DEFAULT_MODEL

    try {
      const wav = await (async () => {
        const release = await mutex.acquire()
        try {
          // Load-on-demand, preserving this engine's pre-existing behaviour: a
          // call that arrives before any activate() loads the bundle it needs.
          if (state !== 'ready' || loadedLanguage !== language)
            await doLoadModel(language, { signal: options?.signal })

          state = 'running'
          updateInferenceStatus(POCKET_STATUS_ID, { state: 'running' })

          const hfToken = typeof localStorage !== 'undefined' ? localStorage.getItem('settings/connection/hf-token') || undefined : undefined
          const w = host.ensure().worker
          const { context } = createContext(w)
          const invokeGenerate = defineStreamInvoke(context, pocketTtsGenerateEvent)

          const stream = invokeGenerate(
            {
              text: input.text,
              voiceId: input.voiceId,
              language: input.language,
              cpuThreads: input.cpuThreads,
              promptAudioWaveform: input.promptAudioWaveform,
              promptAudioChannels: input.promptAudioChannels,
              promptVoiceEmbedding: input.promptVoiceEmbedding,
              predefinedVoiceName: input.predefinedVoiceName,
              hfToken,
            },
            { signal: options?.signal },
          )

          const chunks: Float32Array[] = []
          let samplingRate = 24000
          let freshlyEncodedEmbedding: PocketTtsVoiceEmbedding | undefined

          for await (const chunk of stream) {
            if (chunk.kind === 'voice-embedding' && chunk.voiceEmbedding) {
              freshlyEncodedEmbedding = chunk.voiceEmbedding
              continue
            }
            if (chunk.samples) {
              chunks.push(chunk.samples)
              if (chunk.samplingRate)
                samplingRate = chunk.samplingRate
            }
          }

          // Persist freshly-encoded voice embedding for subsequent cache hits
          if (freshlyEncodedEmbedding) {
            try {
              const { default: localforage } = await import('localforage')
              const metaStore = localforage.createInstance({ name: 'pocket-voice-profiles-metadata' })
              const existing = await metaStore.getItem<any>(input.voiceId)
              if (existing)
                await metaStore.setItem(input.voiceId, { ...existing, promptVoiceEmbedding: freshlyEncodedEmbedding })
            }
            catch (err) {
              // Non-fatal: caching is an optimization only
              console.warn('[PocketTtsEngine] Failed to persist promptVoiceEmbedding:', err)
            }
          }

          state = 'ready'
          updateInferenceStatus(POCKET_STATUS_ID, { state: 'ready' })

          // A completed stream with no audio is a dropped result, not a valid
          // silent utterance — surface it rather than returning a header-only WAV.
          if (chunks.length === 0)
            throw new Error('Pocket TTS: worker yielded no audio samples.')

          return encodeWav(concatFloat32(chunks), samplingRate, 1)
        }
        catch (err) {
          // A caller cancellation is request-level, not a worker failure: the
          // worker and the loaded bundle are intact, so return to 'ready'.
          if (options?.signal?.aborted) {
            state = 'ready'
            throw new InferenceAbortError(typeof options.signal.reason === 'string' ? options.signal.reason : undefined)
          }
          state = 'error'
          updateInferenceStatus(POCKET_STATUS_ID, { state: 'error' })
          throw err
        }
        finally {
          release()
        }
      })()

      return { ok: true, value: wav }
    }
    catch (error) {
      return { ok: false, error: toContractFailure(error, 'inference') }
    }
  }

  function terminate(): void {
    host.terminate()
    state = 'terminated'
  }

  return {
    manifest: POCKET_TTS_ENGINE_MANIFEST,
    activate,
    convert,
    terminate,
    get state() { return state },
    get codecConfig() { return codecConfig },
  }
}
