import type { PocketTtsVoiceEmbedding } from '@proj-airi/inference-sdk/contract'
import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'

import { getPocketTtsProvider, preprocessPocketReferenceAudio } from '../../audio/pocket'
import { getStarterVoiceArrayBuffer, isStarterVoiceId, STARTER_VOICE_CATALOG } from '../../audio/starter-voices'
import { defineProvider } from '../registry'
import { normalizePocketLangFolder, POCKET_TTS_BUILTIN_PRESET_IDS, pocketPredefinedVoicesForLanguage } from './voices'

/** The default language bundle, and the one every catalog id is named after. */
const defaultModel = 'english_2026-04'

/** The mimi_encoder reference rate; the worker's codec expects 24 kHz mono. */
const referenceSampleRate = 24000

export interface PocketTtsLocalConfig {
  model?: string
  language?: string
  voiceId?: string
  cpuThreads?: number
}

const pocketTtsLocalFields = {
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.pocket-tts-local.fields.field.model.label',
    default: defaultModel,
  },
  language: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.pocket-tts-local.fields.field.language.label',
    default: 'english',
  },
  voiceId: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.pocket-tts-local.fields.field.voice-id.label',
    default: '',
  },
  cpuThreads: {
    control: 'number',
    labelKey: 'settings.pages.providers.provider.pocket-tts-local.fields.field.cpu-threads.label',
    default: 4,
  },
} satisfies ProviderFormFields<PocketTtsLocalConfig>

export const providerPocketTtsLocal = defineProvider<PocketTtsLocalConfig>({
  id: 'pocket-tts-local',
  name: 'Pocket TTS (Kyutai Local)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.pocket-tts-local.title'),
  description: 'Native AI - Low-latency CPU text-to-speech & voice cloning (0.1B Multilingual)',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.pocket-tts-local.description'),
  tasks: ['text-to-speech'],
  icon: 'i-solar:speaker-minimalistic-bold-duotone',
  requiresCredentials: false,

  fields: pocketTtsLocalFields,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'pocket-tts',

  /** Cloned voices live in this browser, under these two localforage instances. */
  voiceClone: {
    metaStore: 'pocket-voice-profiles-metadata',
    blobStore: 'pocket-voice-profiles-blobs',
  },

  /** The voices the picker offers. */
  taskVoices: {
    speech: [
      { id: 'anna', name: 'Anna (Female · Conversational)', group: 'Pocket Voices' },
      { id: 'eve', name: 'Eve (Female · Conversational)', group: 'Pocket Voices' },
      { id: 'jane', name: 'Jane (Female · Conversational)', group: 'Pocket Voices' },
      { id: 'charles', name: 'Charles (Male · Conversational)', group: 'Pocket Voices' },
      { id: 'george', name: 'George (Male · Conversational)', group: 'Pocket Voices' },
    ],
  },

  /** CoreML assets, held by the platform rather than a browser cache. */
  cache: { store: 'native' },

  async createProvider(_config) {
    const adapter = await getPocketTtsProvider()

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        baseURL: 'http://pocket-tts-local/v1/',
        model: defaultModel,
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (!init?.body || typeof init.body !== 'string') {
            throw new Error('Invalid request body')
          }

          const body = JSON.parse(init.body) as { input?: string, voice?: string, language?: string }
          const text = body.input || ''
          const voiceId = body.voice || ''

          let promptAudioWaveform: Float32Array | undefined
          const promptAudioChannels = 1
          let promptVoiceEmbedding: PocketTtsVoiceEmbedding | undefined
          let predefinedVoiceName: string | undefined

          if (voiceId) {
            if (isStarterVoiceId(voiceId)) {
              const rawBuf = await getStarterVoiceArrayBuffer(voiceId)
              if (rawBuf) {
                promptAudioWaveform = await preprocessPocketReferenceAudio(rawBuf, referenceSampleRate, 1)
              }
            }
            // Built-in preset: predefined safetensors path (no localforage lookup)
            else if ((POCKET_TTS_BUILTIN_PRESET_IDS as readonly string[]).includes(voiceId)) {
              predefinedVoiceName = voiceId
            }
            else {
              try {
                const { default: localforage } = await import('localforage')
                const metaStore = localforage.createInstance({ name: 'pocket-voice-profiles-metadata' })
                const blobStore = localforage.createInstance({ name: 'pocket-voice-profiles-blobs' })

                const profileMeta = await metaStore.getItem<{ promptVoiceEmbedding?: PocketTtsVoiceEmbedding }>(voiceId)
                if (profileMeta?.promptVoiceEmbedding) {
                  promptVoiceEmbedding = profileMeta.promptVoiceEmbedding
                }
                else {
                  const blob = await blobStore.getItem<Blob>(voiceId)
                  if (blob) {
                    const arrayBuf = await blob.arrayBuffer()
                    promptAudioWaveform = await preprocessPocketReferenceAudio(arrayBuf, referenceSampleRate, 1)
                  }
                }
              }
              catch {
                // A missing profile is not fatal: synthesis falls back to the voice the
                // worker picks on its own.
              }
            }
          }

          const wavBuffer = encodeWav(await settle(adapter.invoke({
            text,
            voiceId: voiceId || 'default',
            language: body.language || defaultModel,
            cpuThreads: 4,
            promptAudioWaveform,
            promptAudioChannels,
            promptVoiceEmbedding,
            predefinedVoiceName,
          }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))

          return new Response(wavBuffer, {
            status: 200,
            headers: {
              'Content-Type': 'audio/wav',
            },
          })
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'english_2026-04',
        name: 'Pocket TTS English (100M)',
        provider: 'pocket-tts-local',
        contextLength: 4096,
      },
      {
        id: 'french_24l',
        name: 'Pocket TTS French (24L)',
        provider: 'pocket-tts-local',
        contextLength: 4096,
      },
      {
        id: 'spanish_24l',
        name: 'Pocket TTS Spanish (24L)',
        provider: 'pocket-tts-local',
        contextLength: 4096,
      },
      {
        id: 'german_24l',
        name: 'Pocket TTS German (24L)',
        provider: 'pocket-tts-local',
        contextLength: 4096,
      },
      {
        id: 'portuguese_24l',
        name: 'Pocket TTS Portuguese (24L)',
        provider: 'pocket-tts-local',
        contextLength: 4096,
      },
      {
        id: 'italian_24l',
        name: 'Pocket TTS Italian (24L)',
        provider: 'pocket-tts-local',
        contextLength: 4096,
      },
    ],

    // Download hook: activating a language bundle fetches its weights (OPFS cache
    // first), and the engine answers with percent/file/bytes for the progress bar.
    async loadModel(config, _provider, hooks) {
      const adapter = await getPocketTtsProvider()
      unwrapContractResult(await adapter.activate({
        profileId: DEFAULT_PROVIDER_PROFILE_ID,
        model: config.language || 'english',
        onProgress: (progress: ProgressPayload) => {
          hooks?.onProgress?.({
            status: 'progress',
            file: progress.file || 'pocket_tts.onnx',
            name: progress.file || 'pocket_tts.onnx',
            progress: progress.percent,
            loaded: progress.loaded ?? 0,
            total: progress.total ?? 0,
          })
        },
      }))
    },

    // Bundled starter voices first (the onboarding's offline path), then the presets of
    // the configured language bundle, then the user's cloned profiles.
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const starterVoices: VoiceInfo[] = STARTER_VOICE_CATALOG.map(v => ({
        id: v.id,
        name: `★ ${v.name}`,
        provider: 'pocket-tts-local',
        languages: [{ code: v.languageCode, title: v.languageTitle }],
        gender: v.gender,
        description: v.description,
      }))

      // Resolve the language bundle folder from the provider config (bare code or bundle
      // id) so built-in presets filter to the active language.
      const langFolder = normalizePocketLangFolder(config.language || config.model || defaultModel)
      const builtin = pocketPredefinedVoicesForLanguage(langFolder)

      try {
        const { default: localforage } = await import('localforage')
        const metaStore = localforage.createInstance({ name: 'pocket-voice-profiles-metadata' })
        const customVoices: VoiceInfo[] = []
        await metaStore.iterate<{ id?: string, name?: string }, void>((val) => {
          if (val && val.id && val.name) {
            // Custom cloned profiles stay visible for every language; users recondition
            // them per language at generation time.
            customVoices.push({
              id: val.id,
              name: val.name,
              provider: 'pocket-tts-local',
              languages: [{ code: 'en-US', title: 'English' }],
            })
          }
        })
        return [...starterVoices, ...builtin, ...customVoices]
      }
      catch {
        return [...starterVoices, ...builtin]
      }
    },
  },

  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
