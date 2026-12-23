import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createModelProvider, createSpeechProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://api.x.ai/v1/'

export interface XaiAudioSpeechConfig {
  apiKey?: string
  baseUrl?: string
}

const xaiAudioSpeechFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<XaiAudioSpeechConfig>

function resolveBaseUrl(config: XaiAudioSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
  return raw.endsWith('/')
    ? raw
    : `${raw}/`
}

export const providerXaiAudioSpeech = defineProvider<XaiAudioSpeechConfig>({
  id: 'xai-audio-speech',
  name: 'xAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.xai-audio-speech.title'),
  description: 'Real-time Intelligence - Native xAI speech synthesis',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.xai-audio-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:xai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: xaiAudioSpeechFields,

  // Merges model discovery with the speech surface, as `comet-api-speech` does.
  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseURL = resolveBaseUrl(config)

    return merge(
      createModelProvider({ apiKey, baseURL }),
      createSpeechProvider({ apiKey, baseURL }),
    )
  },

  extraMethods: {
    // xAI ships six voices for TTS and no listing endpoint.
    // https://docs.x.ai/docs/guides/voice
    listVoices: async (): Promise<VoiceInfo[]> => [
      {
        id: 'Ara',
        name: 'Ara',
        provider: 'xai-audio-speech',
        description: 'Female voice (default)',
        gender: 'female',
        languages: [],
      },
      {
        id: 'Rex',
        name: 'Rex',
        provider: 'xai-audio-speech',
        description: 'Male voice',
        gender: 'male',
        languages: [],
      },
      {
        id: 'Sal',
        name: 'Sal',
        provider: 'xai-audio-speech',
        description: 'Voice',
        languages: [],
      },
      {
        id: 'Eve',
        name: 'Eve',
        provider: 'xai-audio-speech',
        description: 'Female voice',
        gender: 'female',
        languages: [],
      },
      {
        id: 'Una',
        name: 'Una',
        provider: 'xai-audio-speech',
        description: 'Female voice',
        gender: 'female',
        languages: [],
      },
      {
        id: 'Leo',
        name: 'Leo',
        provider: 'xai-audio-speech',
        description: 'Male voice',
        gender: 'male',
        languages: [],
      },
    ],
    // A single TTS endpoint without model selection.
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'grok-2-tts',
        name: 'Grok 2 TTS',
        provider: 'xai-audio-speech',
        description: 'xAI Grok text-to-speech model',
        contextLength: 0,
        deprecated: false,
      },
    ],
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  // No speech-synthesis check exists here: validation runs an HTTP probe of the base URL.
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
    }),
  },
})
