import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { apiKeyField, baseUrlField } from '../../fields'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://api.xiaomimimo.com/v1/'
const defaultModel = 'mimo-v2.5-tts'
const defaultVoice = 'mimo_default'

export interface MimoSpeechConfig {
  apiKey?: string
  baseUrl?: string
}

const mimoSpeechFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<MimoSpeechConfig>

function resolveBaseUrl(config: MimoSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
  return raw.endsWith('/')
    ? raw
    : `${raw}/`
}

// MiMo's TTS is a chat completion whose assistant message carries the audio: the
// provider keeps the OpenAI speech surface and unwraps the base64 WAV on the way back.
export const providerMimoAudioSpeech = defineProvider<MimoSpeechConfig>({
  id: 'mimo-audio-speech',
  name: 'Xiaomi MiMo',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.mimo.title'),
  description: 'api.xiaomimimo.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.mimo.description'),
  tasks: ['text-to-speech'],
  icon: 'i-simple-icons:xiaomi',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: mimoSpeechFields,

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseUrl = resolveBaseUrl(config)

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: (model) => {
        const requestedModel = model || defaultModel

        return {
          baseURL: baseUrl,
          model: requestedModel,
          async fetch(_input: RequestInfo | URL, init?: RequestInit) {
            if (!init?.body || typeof init.body !== 'string')
              throw new Error('Invalid request body')

            const body = JSON.parse(init.body) as { input?: string, voice?: string, model?: string }
            const response = await fetch(new URL('chat/completions', baseUrl), {
              method: 'POST',
              // MiMo authenticates with the `api-key` header rather than a bearer token.
              headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
              body: JSON.stringify({
                model: body.model || requestedModel,
                messages: [
                  { role: 'user', content: 'Synthesize speech' },
                  { role: 'assistant', content: body.input ?? '' },
                ],
                audio: { voice: body.voice || defaultVoice, format: 'wav' },
              }),
            })

            if (!response.ok) {
              const errorText = await response.text().catch(() => '')
              throw new Error(`MiMo TTS request failed: ${response.status} ${response.statusText}${errorText
                ? ` — ${errorText}`
                : ''}`)
            }

            const data = await response.json() as { choices?: Array<{ message?: { audio?: { data?: string } } }> }
            const audioBase64 = data.choices?.[0]?.message?.audio?.data
            if (!audioBase64)
              throw new Error('MiMo TTS response missing audio data')

            const binary = atob(audioBase64)
            const bytes = new Uint8Array(binary.length)
            for (let index = 0; index < binary.length; index++)
              bytes[index] = binary.charCodeAt(index)

            return new Response(bytes.buffer, {
              status: 200,
              headers: { 'Content-Type': 'audio/wav' },
            })
          },
        }
      },
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'mimo-v2.5-tts',
        name: 'MiMo v2.5 TTS',
        provider: 'mimo-audio-speech',
        description: 'Preset voice synthesis with the built-in MiMo voice list',
      },
      {
        id: 'mimo-v2.5-tts-voicedesign',
        name: 'MiMo v2.5 TTS Voice Design',
        provider: 'mimo-audio-speech',
        description: 'Design a new voice from a natural language description',
      },
      {
        id: 'mimo-v2.5-tts-voiceclone',
        name: 'MiMo v2.5 TTS Voice Clone',
        provider: 'mimo-audio-speech',
        description: 'Clone a voice from a base64-encoded audio sample',
      },
    ],
    listVoices: async (): Promise<VoiceInfo[]> => [
      {
        id: 'mimo_default',
        name: 'MiMo-默认',
        provider: 'mimo-audio-speech',
        gender: 'female',
        languages: [
          { code: 'en', title: 'English' },
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: '冰糖',
        name: '冰糖',
        provider: 'mimo-audio-speech',
        gender: 'female',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: '茉莉',
        name: '茉莉',
        provider: 'mimo-audio-speech',
        gender: 'female',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: '苏打',
        name: '苏打',
        provider: 'mimo-audio-speech',
        gender: 'male',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: '白桦',
        name: '白桦',
        provider: 'mimo-audio-speech',
        gender: 'male',
        languages: [
          { code: 'zh', title: 'Chinese' },
        ],
      },
      {
        id: 'Mia',
        name: 'Mia',
        provider: 'mimo-audio-speech',
        gender: 'female',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'Chloe',
        name: 'Chloe',
        provider: 'mimo-audio-speech',
        gender: 'female',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'Milo',
        name: 'Milo',
        provider: 'mimo-audio-speech',
        gender: 'male',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
      {
        id: 'Dean',
        name: 'Dean',
        provider: 'mimo-audio-speech',
        gender: 'male',
        languages: [
          { code: 'en', title: 'English' },
        ],
      },
    ],
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'mimo-audio-speech:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const resolved = config as MimoSpeechConfig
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
