/**
 * MOSS TTS (Nano) provider: text plus a voice in, one decoded `AudioClip` out.
 *
 * `invoke` accumulates the worker's PCM into one buffer and persists freshly encoded
 * reference codes for the next call. It runs on WASM under its own mutex, not `GpuWorkerHost`.
 */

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
import { consumeLoadStream, mossGenerateEvent, mossLoadEvent, mossUnloadEvent } from '@proj-airi/inference-sdk/contract'
import { createGpuWorkerHost } from '@proj-airi/inference-sdk/gpu-worker-host'
import { InferenceAbortError } from '@proj-airi/inference-sdk/protocol'
import { INFERENCE_PROVIDER_CONTRACT_VERSION, toContractFailure, unary } from '@proj-airi/inference-sdk/provider-contract'
import { removeInferenceStatus, updateInferenceStatus } from '@proj-airi/inference-sdk/runtime'

/** The one model this provider ships, and the status id it reports under. */
export const MOSS_MODEL_ID = 'moss-tts-nano-100m'
const MOSS_STATUS_ID = 'moss-tts-nano'

/** What a MOSS conversion reads: the sentence, the voice, the decoder settings, and a waveform or codes. */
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

export interface MossProvider extends InferenceProvider<'audio', MossConvertInput> {
  /** Load the resident weights (OPFS cache first, Hugging Face otherwise). */
  activate: (options?: ProviderActivationOptions) => Promise<ContractResult<ProviderActivationReport>>
  readonly state: 'idle' | 'loading' | 'ready' | 'running' | 'error' | 'terminated'
  /** Codec packing info reported by the worker after load. */
  readonly codecConfig: { sample_rate: number, channels: number } | null
}

/** What MOSS declares: `unary`, and `sampled` — a chosen `samplingMode` means no result cache. */
export const MOSS_PROVIDER_MANIFEST: ConvertManifest = {
  id: 'moss',
  kind: 'convert',
  name: 'MOSS TTS (Nano)',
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

export function createMossProvider(): MossProvider {
  let state: MossProvider['state'] = 'idle'
  let codecConfig: { sample_rate: number, channels: number } | null = null

  function getRpc(w: Worker) {
    const { context } = createContext(w)
    return {
      load: defineStreamInvoke(context, mossLoadEvent),
      generate: defineStreamInvoke(context, mossGenerateEvent),
      unload: defineStreamInvoke(context, mossUnloadEvent),
    }
  }

  // Residency host, GPU half unused: MOSS runs on WASM with its own thread budget,
  // allocating no VRAM or shared GPU slot. It buys supervision: lazy spawn, one
  // terminate() owner, crash detection, restart backoff and the OOM-storm halt.
  // TTL is off — no unload-weights op; the 100 MB model re-downloads on reload.
  const host = createGpuWorkerHost({
    modelId: MOSS_STATUS_ID,
    createWorker: () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      // The host owns teardown; this listener exists only so the provider's own state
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

  async function activate(options?: ProviderActivationOptions): Promise<ContractResult<ProviderActivationReport>> {
    if (options?.model && options.model !== MOSS_MODEL_ID) {
      return {
        ok: false,
        error: {
          behavior: 'stop',
          code: 'LOAD_FAILED',
          message: `unknown MOSS model '${options.model}'; this provider only ships '${MOSS_MODEL_ID}'`,
        },
      }
    }

    try {
      await host.runExclusive(async () => {
        state = 'loading'
        updateInferenceStatus(MOSS_STATUS_ID, { state: 'downloading', device: 'wasm' })

        try {
          const rpc = host.ensure()
          const hfToken = typeof localStorage !== 'undefined'
            ? localStorage.getItem('settings/connection/hf-token') || undefined
            : undefined
          const stream = rpc.load(
            { device: 'wasm', dtype: 'fp32', hfToken },
            { signal: options?.signal },
          )

          const readyInfo = await consumeLoadStream(stream, (progress) => {
            updateInferenceStatus(MOSS_STATUS_ID, { progress })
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

          state = 'ready'
          updateInferenceStatus(MOSS_STATUS_ID, { state: 'ready' })
        }
        catch (error) {
          state = 'error'
          updateInferenceStatus(MOSS_STATUS_ID, { state: 'error' })
          throw error
        }
      })

      return {
        ok: true,
        value: {
          model: MOSS_MODEL_ID,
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
    input: MossConvertInput,
    options?: ProviderInvokeOptions,
  ): Promise<ContractResult<AudioClip>> {
    try {
      const clip = await host.runExclusive(async () => {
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
              const existing = await metaStore.getItem<unknown>(input.voiceId)
              if (existing) {
                await metaStore.setItem(input.voiceId, { ...existing, promptAudioCodes: freshlyEncodedCodes })
              }
            }
            catch (err) {
              // Non-fatal: caching is an optimization only
              console.warn('[MossProvider] Failed to cache prompt_audio_codes:', err)
            }
          }

          if (chunks.length === 0)
            throw new Error('MOSS: generated audio stream was empty.')

          const samples = concatFloat32(chunks)

          state = 'ready'
          return { samples, sampleRate: samplingRate, channels: 1 }
        }
        catch (error) {
          // A caller cancellation is request-level: the worker and the loaded
          // model are intact, so return to 'ready' and report CANCELLED.
          state = 'ready'
          if (options?.signal?.aborted) {
            throw new InferenceAbortError(typeof options.signal.reason === 'string'
              ? options.signal.reason
              : undefined)
          }
          throw error
        }
      })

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
  }

  return {
    manifest: MOSS_PROVIDER_MANIFEST,
    activate,
    invoke: unary<'audio', MossConvertInput, AudioClip>(convertClip),
    terminate,
    get state() { return state },
    get codecConfig() { return codecConfig },
  }
}
