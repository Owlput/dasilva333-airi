/**
 * Kyutai Pocket TTS provider: text plus a voice in, one decoded `AudioClip` out.
 *
 * `invoke` accumulates the worker's PCM into one buffer and persists a freshly encoded
 * voice embedding for the next call. It runs on WASM under its own mutex, not `GpuWorkerHost`.
 */

import type { PocketTtsVoiceEmbedding } from '@proj-airi/inference-sdk/contract'
import type {
  AudioClip,
  ContractResult,
  ConvertManifest,
  InferenceProvider,
  ProviderActivationOptions,
  ProviderActivationReport,
  ProviderInvokeOptions,
} from '@proj-airi/inference-sdk/provider-contract'

import { defineStreamInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'
import { consumeLoadStream, pocketTtsGenerateEvent, pocketTtsLoadEvent } from '@proj-airi/inference-sdk/contract'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError } from '@proj-airi/inference-sdk/protocol'
import { DEFAULT_PROVIDER_PROFILE_ID, INFERENCE_PROVIDER_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/provider-contract'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'
import { Mutex } from 'async-mutex'

const POCKET_STATUS_ID = 'pocket-tts-local'
/** The bundle a caller gets when it does not name one. */
export const POCKET_TTS_DEFAULT_MODEL = 'english_2026-04'

/** What a Pocket TTS conversion reads: the sentence, the voice, and a waveform or a cached embedding. */
export interface PocketTtsConvertInput {
  text: string
  voiceId: string
  /** Language bundle; overrides the provider's activated language for this call. */
  language?: string
  cpuThreads?: number
  promptAudioWaveform?: Float32Array
  promptAudioChannels?: number
  promptVoiceEmbedding?: PocketTtsVoiceEmbedding
  predefinedVoiceName?: string
}

export interface PocketTtsProvider extends InferenceProvider<'audio', PocketTtsConvertInput> {
  /** Load the weights for `model` (a language bundle); defaults to English. */
  activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** Codec packing info reported by the worker after load. */
  readonly codecConfig: { sample_rate: number, channels: number } | null
}

/** What Pocket TTS declares: `unary`, `sampled` (no result cache), and an open list of bundles. */
export const POCKET_TTS_PROVIDER_MANIFEST: ConvertManifest = {
  id: 'pocket-tts',
  kind: 'convert',
  name: 'Pocket TTS',
  providerVersion: '0.1.0',
  contractVersion: INFERENCE_PROVIDER_CONTRACT_VERSION,
  reads: ['text'],
  writes: 'audio',
  shape: 'unary',
  residency: 'resident',
  determinism: 'sampled',
  statefulness: 'stateless',
  requirements: { wasm: true, worker: true },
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

export function createPocketTtsProvider(): PocketTtsProvider {
  let state: PocketTtsProvider['state'] = 'idle'
  let codecConfig: { sample_rate: number, channels: number } | null = null
  // Which language bundle is resident. Adapter-owned; the worker keeps its own
  // copy, but only this side can answer "is the requested bundle the loaded one".
  let loadedLanguage: string | null = null
  const mutex = new Mutex()

  // Residency host, GPU half unused: Pocket TTS is WASM with its own thread
  // budget. It owns spawn, teardown, crash detection, restart backoff and the
  // OOM-storm halt. The provider keeps its own lock for critical sections spanning
  // status transitions the host does not know. TTL is off — no unload-weights op,
  // so an idle eviction would only cost a re-download.
  const host = createGpuWorkerHost({
    modelId: POCKET_STATUS_ID,
    createWorker: () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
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

  async function doLoadModel(language: string, options?: ProviderActivationOptions): Promise<void> {
    state = 'loading'
    updateInferenceStatus(POCKET_STATUS_ID, {
      state: 'downloading',
      device: 'wasm',
      progress: { phase: 'download', percent: 0 },
    })

    const hfToken = typeof localStorage !== 'undefined'
      ? localStorage.getItem('settings/connection/hf-token') || undefined
      : undefined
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
      if (options?.signal?.aborted) {
        throw new InferenceAbortError(typeof options.signal.reason === 'string'
          ? options.signal.reason
          : undefined)
      }
      throw error
    })

    const codec = readyInfo?.metadata?.codecConfig as { sample_rate?: unknown, channels?: unknown } | undefined
    if (codec && typeof codec.sample_rate === 'number' && typeof codec.channels === 'number') {
      codecConfig = { sample_rate: codec.sample_rate, channels: codec.channels }
    }

    loadedLanguage = language
    state = 'ready'
    updateInferenceStatus(POCKET_STATUS_ID, { state: 'ready' })
  }

  async function activate(options?: ProviderActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    const language = options?.model ?? POCKET_TTS_DEFAULT_MODEL

    // Re-activating the bundle that is already resident is a no-op, so a caller
    // may ask unconditionally before speaking.
    if (state === 'ready' && loadedLanguage === language) {
      options?.onProgress?.({ phase: 'download', percent: 100 })
      return {
        ok: true,
        value: { model: language },
      }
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

      return {
        ok: true,
        value: {
          model: language,
          details: { codec: codecConfig },
        },
      }
    }
    catch (error) {
      return {
        ok: false,
        error: toContractFailure(error, 'load'),
      }
    }
  }

  async function convertClip(
    input: PocketTtsConvertInput,
    options?: ProviderInvokeOptions,
  ): Promise<ContractResult<AudioClip>> {
    const language = input.language ?? loadedLanguage ?? POCKET_TTS_DEFAULT_MODEL

    try {
      const clip = await (async () => {
        const release = await mutex.acquire()
        try {
          // Load-on-demand, preserving this provider's pre-existing behaviour: a
          // call that arrives before any activate() loads the bundle it needs.
          if (state !== 'ready' || loadedLanguage !== language)
            await doLoadModel(language, { profileId: options?.profileId ?? DEFAULT_PROVIDER_PROFILE_ID, signal: options?.signal })

          state = 'running'
          updateInferenceStatus(POCKET_STATUS_ID, { state: 'running' })

          const hfToken = typeof localStorage !== 'undefined'
            ? localStorage.getItem('settings/connection/hf-token') || undefined
            : undefined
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
              const existing = await metaStore.getItem<unknown>(input.voiceId)
              if (existing)
                await metaStore.setItem(input.voiceId, { ...existing, promptVoiceEmbedding: freshlyEncodedEmbedding })
            }
            catch (err) {
              // Non-fatal: caching is an optimization only
              console.warn('[PocketTtsProvider] Failed to persist promptVoiceEmbedding:', err)
            }
          }

          state = 'ready'
          updateInferenceStatus(POCKET_STATUS_ID, { state: 'ready' })

          // A completed stream with no audio is a dropped result, not a valid
          // silent utterance — surface it rather than returning a header-only WAV.
          if (chunks.length === 0)
            throw new Error('Pocket TTS: worker yielded no audio samples.')

          return {
            samples: concatFloat32(chunks),
            sampleRate: samplingRate,
            channels: 1,
          }
        }
        catch (err) {
          // A caller cancellation is request-level, not a worker failure: the
          // worker and the loaded bundle are intact, so return to 'ready'.
          if (options?.signal?.aborted) {
            state = 'ready'
            throw new InferenceAbortError(typeof options.signal.reason === 'string'
              ? options.signal.reason
              : undefined)
          }
          state = 'error'
          updateInferenceStatus(POCKET_STATUS_ID, { state: 'error' })
          throw err
        }
        finally {
          release()
        }
      })()

      return { ok: true, value: clip }
    }
    catch (error) {
      return {
        ok: false,
        error: toContractFailure(error, 'inference'),
      }
    }
  }

  function terminate(): void {
    host.terminate()
    state = 'terminated'
  }

  return {
    manifest: POCKET_TTS_PROVIDER_MANIFEST,
    activate,
    invoke: unary<'audio', PocketTtsConvertInput, AudioClip>(convertClip),
    terminate,
    get state() { return state },
    get codecConfig() { return codecConfig },
  }
}
