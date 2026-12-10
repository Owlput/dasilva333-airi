import type { TranscriptionProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'

import { DEFAULT_PROVIDER_PROFILE_ID, settle, unwrapContractResult } from '@proj-airi/inference-sdk'
import { DEFAULT_WHISPER_MODEL, WHISPER_MODELS } from '@proj-airi/inference-sdk/constants'
import { getWhisperProvider } from '@proj-airi/inference-transformers/whisper/client'
import { isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'
import { z } from 'zod'

import { defineProvider } from '../registry'

/** Sample rate Whisper's processor expects (16 kHz mono PCM). */
const WHISPER_SAMPLE_RATE = 16000

const whisperLocalConfigSchema = z.object({
  model: z
    .string()
    .optional()
    .default(DEFAULT_WHISPER_MODEL),
  language: z
    .string()
    .optional()
    .default('en'),
})

type WhisperLocalConfig = z.input<typeof whisperLocalConfigSchema>

/**
 * Decode an audio Blob (any browser-supported container: wav/webm/ogg/mp4…) to
 * the 16 kHz mono `Float32Array` the Whisper worker consumes.
 *
 * NOTICE:
 * Constructing the `AudioContext` at 16 kHz makes `decodeAudioData` resample to
 * that rate for us; otherwise we'd have to resample by hand. Multi-channel audio
 * is downmixed to mono (Whisper is mono-only) by averaging channels.
 */
async function decodeToWhisperAudio(blob: Blob): Promise<Float32Array> {
  const audioContext = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE })
  try {
    const arrayBuffer = await blob.arrayBuffer()
    const decoded = await audioContext.decodeAudioData(arrayBuffer)
    if (decoded.numberOfChannels === 1)
      return decoded.getChannelData(0)

    const left = decoded.getChannelData(0)
    const right = decoded.getChannelData(1)
    const mono = new Float32Array(left.length)
    for (let i = 0; i < left.length; i++)
      mono[i] = (left[i] + right[i]) / 2
    return mono
  }
  finally {
    // Release the audio hardware/graph; decoding doesn't need a running context.
    await audioContext.close()
  }
}

/**
 * Whether this device can run Whisper in the renderer.
 *
 * NOTICE: copied from `packages/stage-ui/src/stores/providers/helpers.ts`, which
 * cannot be imported here (that package is the one being emptied). Same policy: a
 * WebGPU adapter is enough, otherwise 8 GB of device memory, which is the
 * practical floor for the WASM fallback. Hoist it once a second local engine
 * needs it.
 */
async function isBrowserAndMemoryEnough(): Promise<boolean> {
  if (await isWebGPUSupported())
    return true

  const deviceMemory = (globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory
  return typeof deviceMemory === 'number' && deviceMemory >= 8
}

/** Configuration captured when the provider instance is created. */
export interface WhisperLocalProviderConfig {
  /**
   * Whisper transcription language as an ISO 639-1 code (e.g. `"en"`).
   * @default 'en'
   */
  language?: string
}

/**
 * Local Whisper transcription provider.
 *
 * Use when:
 * - Wiring in-browser Whisper ASR as a `transcription` provider so the hearing
 *   store can drive it through `generateTranscription` with no special-casing.
 *
 * Expects:
 * - A WebGPU- or WASM-capable browser/Electron renderer; the worker falls back
 *   WebGPU → WASM on its own.
 *
 * Returns:
 * - An OpenAI-compatible {@link TranscriptionProvider}. The returned `fetch`
 *   intercepts the multipart request, decodes the uploaded audio to 16 kHz mono
 *   (see {@link decodeToWhisperAudio}), and runs it through the in-browser
 *   Whisper worker (see {@link getWhisperProvider}) instead of hitting the
 *   network — mirroring the cloud transcription providers' shape.
 */
export function createWhisperLocalTranscriptionProvider(config: WhisperLocalProviderConfig = {}): TranscriptionProvider {
  const defaultLanguage = config.language || 'en'

  return {
    transcription: model => ({
      baseURL: 'http://whisper-local/v1/',
      model,
      headers: {},
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const formData = init?.body as FormData
        const file = formData?.get('file') as Blob | null
        if (!file)
          throw new Error('No audio file provided for transcription.')

        const language = (formData?.get('language') as string) || defaultLanguage
        // The selected model id is the Hugging Face repo (see WHISPER_MODELS).
        const repo = model || DEFAULT_WHISPER_MODEL

        const audioFloat32 = await decodeToWhisperAudio(file)

        const engine = await getWhisperProvider()
        // Load-on-demand, and reload when the requested model differs from what is
        // currently loaded — the engine is a singleton shared across calls.
        // activate() is serialized by the worker host, so concurrent callers don't
        // double-load. Forward the request's abort signal so cancelling/abandoning
        // the fetch actually stops the worker's load (~800 MB download) and
        // inference, rather than letting them run to their own timeout.
        if (engine.state !== 'ready' || engine.loaded?.model !== repo)
          unwrapContractResult(await engine.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: repo, signal: init?.signal ?? undefined }))

        const text = await settle(engine.invoke({ audioFloat32, language }, { profileId: DEFAULT_PROVIDER_PROFILE_ID, signal: init?.signal ?? undefined }))

        // OpenAI transcription response shape: { text }.
        return new Response(JSON.stringify({ text }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    }),
  }
}

/**
 * Local Whisper (in-browser ASR).
 *
 * The weights download on first use and live in the browser's Cache Storage, so this
 * entry is free, credentialless and offline after the first load. `protocol: 'http'`
 * is the OpenAI transcription surface the vendor keeps — the request is answered from
 * the renderer, never over the network; `generateOutput` is the only transcription
 * shape it has, so it is a buffered request/response and not a stream.
 */
export const providerWhisperLocal = defineProvider<WhisperLocalConfig>({
  id: 'whisper-local',
  name: 'Whisper (Local)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.whisper-local.title'),
  description: 'Private & Secure - In-browser transcription via WebGPU',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.whisper-local.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'],
  icon: 'i-lobe-icons:huggingface',
  requiresCredentials: false,
  isAvailableBy: isBrowserAndMemoryEnough,

  // The config form: two selects, both pre-filled, neither localized below because
  // the old registry entry gave these fields no i18n keys.
  createProviderConfig: () => whisperLocalConfigSchema,

  createProvider(config) {
    return createWhisperLocalTranscriptionProvider(config)
  },

  extraMethods: {
    async listModels(): Promise<ModelInfo[]> {
      // The ids are Hugging Face repos handed straight to the worker's load request,
      // which is why no separate id↔repo mapping exists here.
      return WHISPER_MODELS.map(model => ({
        id: model.id,
        name: model.name,
        provider: 'whisper-local',
        description: model.description,
      }))
    },

    // Whisper has no voice catalogue: transcription is speaker-agnostic.
    async listVoices() {
      return []
    },

    // The download hook. Loading is the only expensive step, so it is explicit:
    // the settings page (or the model cache manager) calls this to fetch the
    // weights, and the progress callback is the same shard progress the worker
    // reports.
    async loadModel(config, _provider, hooks) {
      const engine = await getWhisperProvider()
      unwrapContractResult(await engine.activate({
        profileId: DEFAULT_PROVIDER_PROFILE_ID,
        model: config.model || DEFAULT_WHISPER_MODEL,
        onProgress: (progress) => {
          hooks?.onProgress?.({
            status: 'progress',
            name: progress.file ?? 'whisper',
            file: progress.file ?? 'whisper',
            loaded: progress.loaded ?? 0,
            total: progress.total ?? 0,
            progress: progress.percent,
          })
        },
      }))
    },
  },

  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
  }),

  capabilities: {
    transcription: {
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    },
  },
})
