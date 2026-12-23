import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { TranscriptionProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'

import { DEFAULT_PROVIDER_PROFILE_ID, settle, unwrapContractResult } from '@proj-airi/inference-sdk'
import { DEFAULT_WHISPER_MODEL, WHISPER_MODELS } from '@proj-airi/inference-sdk/constants'
import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { getWhisperProvider } from '@proj-airi/inference-transformers/whisper/client'
import { isWebGPUSupported } from '@proj-airi/stage-shared/webgpu'

import { defineProvider } from '../registry'

/** Sample rate Whisper's processor expects (16 kHz mono PCM). */
const WHISPER_SAMPLE_RATE = 16000

export interface WhisperLocalConfig {
  model?: string
  language?: string
}

const whisperLocalFields = {
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.whisper-local.fields.field.model.label',
    default: DEFAULT_WHISPER_MODEL,
  },
  language: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.whisper-local.fields.field.language.label',
    default: 'en',
  },
} satisfies ProviderFormFields<WhisperLocalConfig>

/**
 * Decode any browser-supported audio Blob to the 16 kHz mono `Float32Array` the
 * Whisper worker consumes. NOTICE: `AudioContext` at 16 kHz makes `decodeAudioData`
 * resample; multi-channel audio is downmixed to mono by averaging channels.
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
 * Whether this device can run Whisper in the renderer. NOTICE: copied from
 * `packages/stage-ui/src/stores/providers/helpers.ts` (not importable here);
 * WebGPU adapter is enough, otherwise 8 GB device memory (WASM fallback floor).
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
 * - Registered as an OpenAI-compatible `transcription` provider for the hearing store.
 * - Needs a browser/Electron renderer; the worker falls back WebGPU → WASM on its own.
 * - `fetch` intercepts the multipart request, decodes to 16 kHz mono, and runs the
 *   in-browser Whisper worker instead of the network.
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
        // Load on demand, and reload when the model differs (the engine is a shared
        // singleton). Forward the abort signal so cancelling stops the load (~800 MB)
        // and inference; `activate()` is serialized by the worker host.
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
 * Local Whisper (in-browser ASR). Weights download on first use into Cache Storage, so
 * it is credentialless and offline after the first load. `protocol: 'http'` is the
 * OpenAI surface; requests are answered from the renderer. Buffered, not streaming.
 */
export const providerWhisperLocal = defineProvider<WhisperLocalConfig>({
  id: 'whisper-local',
  // The app fetches these weights itself and keeps them on this device.
  provides: [PROVIDER_SERVICES.nativeModelDownload],
  name: 'Whisper (Local)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.whisper-local.title'),
  description: 'Private & Secure - In-browser transcription via WebGPU',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.whisper-local.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
  icon: 'i-lobe-icons:huggingface',
  requiresCredentials: false,
  isAvailableBy: isBrowserAndMemoryEnough,

  // The config form: two pre-filled selects.
  fields: whisperLocalFields,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'whisper',

  /** The three checkpoints the engine ships. */
  taskModels: {
    hearing: [
      { id: 'openai/whisper-tiny', name: 'Whisper Tiny (~39MB WebGPU)' },
      { id: 'openai/whisper-base', name: 'Whisper Base (~74MB WebGPU)' },
      { id: 'openai/whisper-small', name: 'Whisper Small (~244MB WebGPU)' },
    ],
  },

  /** The weights land in the shared transformers.js scope, keyed by repo id. */
  cache: { store: 'transformers' },

  createProvider(config) {
    return createWhisperLocalTranscriptionProvider(config)
  },

  extraMethods: {
    async listModels(): Promise<ModelInfo[]> {
      // Ids are Hugging Face repos passed straight to the worker's load request.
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

    // The download hook: the settings page (or model cache manager) calls this to fetch
    // weights; the callback reports the worker's shard progress.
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
