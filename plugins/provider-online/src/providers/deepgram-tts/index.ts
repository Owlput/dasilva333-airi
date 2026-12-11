import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { UnDeepgramOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnDeepgram, listVoices } from 'unspeech'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

// Routed through the public unspeech proxy, so this is unspeech's host, not Deepgram's.
const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

export interface DeepgramConfig {
  apiKey?: string
  baseUrl?: string
}

const deepgramFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<DeepgramConfig>

function resolveBaseUrl(config: DeepgramConfig): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : defaultBaseUrl
}

export const providerDeepgramTts = defineProvider<DeepgramConfig>({
  id: 'deepgram-tts',
  name: 'Deepgram',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-tts.title'),
  description: 'deepgram.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-tts.description'),
  tasks: ['text-to-speech'],
  icon: 'i-simple-icons:deepgram',

  fields: deepgramFields,

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    return createUnDeepgram(apiKey, resolveBaseUrl(config)) as SpeechProviderWithExtraOptions<string, UnDeepgramOptions>
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'aura-2',
        name: 'Aura 2',
        provider: 'deepgram-tts',
        description: 'Latest generation Aura model',
      },
      {
        id: 'aura-1',
        name: 'Aura 1',
        provider: 'deepgram-tts',
        description: 'First generation Aura model',
      },
      {
        id: 'aura',
        name: 'Aura (Legacy)',
        provider: 'deepgram-tts',
        description: 'Original Aura model',
        deprecated: true,
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
      const provider = createUnDeepgram(apiKey, resolveBaseUrl(config)) as VoiceProviderWithExtraOptions<UnDeepgramOptions>

      const voices = await listVoices({
        ...provider.voice(),
      })

      return voices.map(voice => ({
        id: voice.id,
        name: voice.name,
        provider: 'deepgram-tts',
        description: voice.description,
        languages: voice.languages,
        gender: voice.labels?.gender,
      }))
    },
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    ...createOpenAICompatibleValidators({ checks: [] }),
  },
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
