import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav, unwrapContractResult } from '@proj-airi/inference-sdk/provider-contract'

import { getMossProvider, preprocessMossReferenceAudio, sanitizeMossInputText } from '../../audio/moss'
import { getStarterVoiceArrayBuffer, isStarterVoiceId, STARTER_VOICE_CATALOG } from '../../audio/starter-voices'
import { defineProvider } from '../registry'

/** The one checkpoint this engine ships; the worker also reports under it. */
const defaultModel = 'moss-tts-nano-100m'

/** Voices the engine builds in, selectable without any uploaded reference clip. */
const builtinVoiceIds = ['Trump', 'LJS']

/**
 * What a MOSS synthesis needs beyond its text: decoder settings and, for cloning, one
 * of two reference-audio representations (channel-planar waveform or worker-encoded codes).
 */
export interface MossNanoLocalConfig {
  model?: string
  voiceId?: string
  cpuThreads?: number
  attentionBackend?: string
  samplingMode?: string
  voiceCloneMaxTokens?: number
}

const mossNanoLocalFields = {
  model: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.moss-nano-local.fields.field.model.label',
    default: defaultModel,
  },
  voiceId: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.moss-nano-local.fields.field.voice-id.label',
    default: '',
  },
  cpuThreads: {
    control: 'number',
    labelKey: 'settings.pages.providers.provider.moss-nano-local.fields.field.cpu-threads.label',
    default: 4,
  },
  attentionBackend: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.moss-nano-local.fields.field.attention-backend.label',
    default: 'sdpa',
  },
  samplingMode: {
    control: 'text',
    labelKey: 'settings.pages.providers.provider.moss-nano-local.fields.field.sampling-mode.label',
    default: 'fixed',
  },
  voiceCloneMaxTokens: {
    control: 'number',
    labelKey: 'settings.pages.providers.provider.moss-nano-local.fields.field.voice-clone-max-tokens.label',
    default: 75,
  },
} satisfies ProviderFormFields<MossNanoLocalConfig>

export const providerMossNanoLocal = defineProvider<MossNanoLocalConfig>({
  id: 'moss-nano-local',
  name: 'Moss TTS (Nano)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.moss-nano-local.title'),
  description: 'Native AI - Local text-to-speech with voice cloning (0.1B Nano)',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.moss-nano-local.description'),
  tasks: ['text-to-speech'],
  icon: 'i-solar:speaker-bold-duotone',
  requiresCredentials: false,

  fields: mossNanoLocalFields,

  // The provider id and the engine id differ; the host activates the engine by this.
  engine: 'moss',

  /** Cloned voices live in this browser, under these two localforage instances. */
  voiceClone: {
    metaStore: 'moss-voice-profiles-metadata',
    blobStore: 'voice-profile-blobs',
  },

  /** The voices the picker offers. */
  taskVoices: {
    speech: [
      { id: 'LJS', name: 'LJ Speech (Female)', group: 'Moss Voices' },
      { id: 'Trump', name: 'Trump (Preset)', group: 'Moss Voices' },
    ],
  },

  /** Single-slot: one vendored checkpoint in its own OPFS directory. */
  cache: { store: 'moss' },

  async createProvider(config) {
    const adapter = await getMossProvider()

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        baseURL: 'http://moss-nano-local/v1/',
        model: defaultModel,
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (!init?.body || typeof init.body !== 'string') {
            throw new Error('Invalid request body')
          }

          const body = JSON.parse(init.body) as { input?: string, voice?: string }
          const text = sanitizeMossInputText(body.input ?? '')
          const voiceId = body.voice

          // Nothing to say (or only acting markers): answer with an empty clip rather
          // than paying for a generation that would produce silence anyway.
          if (!text) {
            return new Response(new ArrayBuffer(0), {
              status: 200,
              headers: { 'Content-Type': 'audio/wav' },
            })
          }

          if (!voiceId) {
            throw new Error('Voice parameter is required')
          }

          // Load model on demand if not ready
          if (adapter.state !== 'ready')
            unwrapContractResult(await adapter.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID }))

          // Custom voice from IndexedDB, if needed: prefer cached prompt_audio_codes;
          // else decode on the main thread (AudioContext is main-thread only) and send
          // a channel-planar waveform the worker feeds to the codec.
          let promptAudioWaveform: Float32Array | undefined
          let promptAudioChannels: number | undefined
          let promptAudioCodes: number[][] | undefined

          if (isStarterVoiceId(voiceId)) {
            const rawBuf = await getStarterVoiceArrayBuffer(voiceId)
            if (rawBuf) {
              const codec = adapter.codecConfig ?? { sample_rate: 16000, channels: 1 }
              promptAudioChannels = codec.channels
              promptAudioWaveform = await preprocessMossReferenceAudio(
                rawBuf,
                codec.sample_rate,
                codec.channels,
              )
            }
          }
          else if (!builtinVoiceIds.includes(voiceId)) {
            const { default: localforage } = await import('localforage')
            const voiceProfileBlobsStore = localforage.createInstance({
              name: 'voice-profile-blobs',
            })
            const voiceProfilesStore = localforage.createInstance({
              name: 'moss-voice-profiles-metadata',
            })

            const metadata = await voiceProfilesStore.getItem<{ promptAudioCodes?: number[][] }>(voiceId)
            promptAudioCodes = metadata?.promptAudioCodes

            if (!promptAudioCodes) {
              const audioBlob = await voiceProfileBlobsStore.getItem<Blob>(voiceId)
              if (audioBlob) {
                const buffer = await audioBlob.arrayBuffer()
                const codec = adapter.codecConfig ?? { sample_rate: 16000, channels: 1 }
                promptAudioChannels = codec.channels
                promptAudioWaveform = await preprocessMossReferenceAudio(
                  buffer,
                  codec.sample_rate,
                  codec.channels,
                )
              }
            }
          }

          const options = {
            cpuThreads: Number(config.cpuThreads ?? 4),
            attentionBackend: config.attentionBackend ?? 'sdpa',
            samplingMode: config.samplingMode ?? 'fixed',
            voiceCloneMaxTokens: Number(config.voiceCloneMaxTokens ?? 75),
            promptAudioWaveform,
            promptAudioChannels,
            promptAudioCodes,
          }

          const wavBuffer = encodeWav(await settle(adapter.invoke(
            { text, voiceId, ...options },
            { profileId: DEFAULT_PROVIDER_PROFILE_ID },
          )))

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
        id: defaultModel,
        name: 'MOSS TTS Nano (100M)',
        provider: 'moss-nano-local',
        contextLength: 4096,
      },
    ],

    // Download hook: the settings page drives this before the playground, and the
    // engine answers with percent/file/bytes for its progress bar.
    async loadModel(_config, _provider, hooks) {
      const adapter = await getMossProvider()
      unwrapContractResult(await adapter.activate({
        profileId: DEFAULT_PROVIDER_PROFILE_ID,
        onProgress: (progress: ProgressPayload) => {
          hooks?.onProgress?.({
            status: 'progress',
            file: progress.file || 'moss_tts_prefill.onnx',
            name: progress.file || 'moss_tts_prefill.onnx',
            progress: progress.percent,
            loaded: progress.loaded ?? 0,
            total: progress.total ?? 0,
          })
        },
      }))
    },

    // The bundled starter voices, the engine's own two, then whatever the user cloned
    // into this provider's IndexedDB stores.
    listVoices: async (): Promise<VoiceInfo[]> => {
      const starterVoices: VoiceInfo[] = STARTER_VOICE_CATALOG.map(v => ({
        id: v.id,
        name: `★ ${v.name}`,
        provider: 'moss-nano-local',
        languages: [
          { code: v.languageCode, title: v.languageTitle },
        ],
        gender: v.gender,
        description: v.description,
      }))

      const builtin: VoiceInfo[] = [
        {
          id: 'Trump',
          name: 'EN Trump',
          provider: 'moss-nano-local',
          languages: [
            { code: 'en-US', title: 'English (US)' },
          ],
          gender: 'male',
        },
        {
          id: 'LJS',
          name: 'EN LJS',
          provider: 'moss-nano-local',
          languages: [
            { code: 'en-US', title: 'English (US)' },
          ],
          gender: 'female',
        },
      ]

      try {
        const { default: localforage } = await import('localforage')
        const voiceProfilesStore = localforage.createInstance({
          name: 'moss-voice-profiles-metadata',
        })
        const customProfiles: VoiceInfo[] = []
        await voiceProfilesStore.iterate<{ id: string, name: string }, void>((val) => {
          customProfiles.push({
            id: val.id,
            name: val.name,
            provider: 'moss-nano-local',
            languages: [
              { code: 'en-US', title: 'English (US)' },
            ],
            gender: 'unknown',
          })
        })

        return [
          ...starterVoices,
          ...builtin,
          ...customProfiles,
        ]
      }
      catch {
        return [
          ...starterVoices,
          ...builtin,
        ]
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
