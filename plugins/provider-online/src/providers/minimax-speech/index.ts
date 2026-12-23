import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { apiKeyField, baseUrlField } from '../../fields'
import { defineProvider } from '../registry'
import { hexToBytes, readSSEAudioStream } from './sse-audio-stream'

const defaultBaseUrl = 'https://api.minimax.io'
const defaultModel = 'speech-2.8-hd'
const defaultVoice = 'English_Graceful_Lady'

export interface MinimaxSpeechConfig {
  apiKey?: string
  baseUrl?: string
}

const minimaxSpeechFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<MinimaxSpeechConfig>

function resolveBaseUrl(config: MinimaxSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
  return raw.replace(/\/+$/, '')
}

// MiniMax answers `/v1/t2a_v2` with SSE events carrying hex-encoded audio, one event per
// slice. The provider keeps the OpenAI speech surface and unwraps the stream into a
// single audio response.
export const providerMinimaxSpeech = defineProvider<MinimaxSpeechConfig>({
  id: 'minimax-speech',
  name: 'MiniMax Speech',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.minimax-speech.title'),
  description: 'minimax.io',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.minimax-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:minimax',
  iconColor: 'i-lobe-icons:minimax-color',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: minimaxSpeechFields,

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseUrl = resolveBaseUrl(config)

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        baseURL: `${baseUrl}/v1/`,
        model: defaultModel,
        async fetch(_input: RequestInfo | URL, init?: RequestInit) {
          if (!init?.body || typeof init.body !== 'string')
            throw new Error('Invalid request body')

          const body = JSON.parse(init.body) as { input?: string, voice?: string, model?: string }
          const response = await fetch(`${baseUrl}/v1/t2a_v2`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: body.model || defaultModel,
              text: body.input ?? '',
              stream: true,
              voice_setting: {
                voice_id: body.voice || defaultVoice,
                speed: 1,
                vol: 1,
                pitch: 0,
              },
              audio_setting: {
                sample_rate: 32000,
                bitrate: 128000,
                format: 'mp3',
                channel: 1,
              },
            }),
          })

          if (!response.ok)
            throw new Error(`MiniMax TTS request failed: ${response.status} ${response.statusText}`)

          return await readSSEAudioStream(
            response,
            // `status: 2` is MiniMax's final summary event, which repeats the audio.
            event => (event.data?.audio && event.data.status !== 2
              ? hexToBytes(event.data.audio)
              : null),
            'audio/mpeg',
          )
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'speech-2.8-hd',
        name: 'Speech 2.8 HD',
        provider: 'minimax-speech',
        description: 'High-definition TTS model with natural prosody',
      },
      {
        id: 'speech-2.8-turbo',
        name: 'Speech 2.8 Turbo',
        provider: 'minimax-speech',
        description: 'Fast TTS model for low-latency scenarios',
      },
    ],
    listVoices: async (): Promise<VoiceInfo[]> => [
      {
        id: 'English_Graceful_Lady',
        name: 'Graceful Lady',
        provider: 'minimax-speech',
        gender: 'female',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'English_Insightful_Speaker',
        name: 'Insightful Speaker',
        provider: 'minimax-speech',
        gender: 'male',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'English_radiant_girl',
        name: 'Radiant Girl',
        provider: 'minimax-speech',
        gender: 'female',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'English_Persuasive_Man',
        name: 'Persuasive Man',
        provider: 'minimax-speech',
        gender: 'male',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'English_Lucky_Robot',
        name: 'Lucky Robot',
        provider: 'minimax-speech',
        gender: 'neutral',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'English_expressive_narrator',
        name: 'Expressive Narrator',
        provider: 'minimax-speech',
        gender: 'neutral',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'Mandarin_Gentle_Woman',
        name: 'Gentle Woman',
        provider: 'minimax-speech',
        gender: 'female',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: 'Mandarin_Steadfast_Man',
        name: 'Steadfast Man',
        provider: 'minimax-speech',
        gender: 'male',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: 'Mandarin_Sweet_Girl',
        name: 'Sweet Girl',
        provider: 'minimax-speech',
        gender: 'female',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: 'Mandarin_Magnetic_Gentleman',
        name: 'Magnetic Gentleman',
        provider: 'minimax-speech',
        gender: 'male',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
    ],
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'minimax-speech:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const resolved = config as MinimaxSpeechConfig
          const errors: Array<{ error: unknown }> = []

          if (typeof resolved.apiKey !== 'string' || !resolved.apiKey.trim()) {
            errors.push({
              error: new Error('API Key is required.'),
            })
          }

          return {
            errors,
            reason: errors.length > 0
              ? errors.map(item => (item.error as Error).message).join(', ')
              : '',
            reasonKey: '',
            valid: errors.length === 0,
          }
        },
      }),
    ],
  },
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
