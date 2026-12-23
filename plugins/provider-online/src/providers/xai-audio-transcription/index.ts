import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createModelProvider, createTranscriptionProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface XaiAudioTranscriptionConfig {
  apiKey?: string
  baseUrl?: string
}

const xaiAudioTranscriptionFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.x.ai/v1/'),
} satisfies ProviderFormFields<XaiAudioTranscriptionConfig>

export const providerXAIAudioTranscription = defineProvider<XaiAudioTranscriptionConfig>({
  id: 'xai-audio-transcription',
  // The catalog calls this vendor "xai".
  vendorAliases: ['xai'],
  name: 'xAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.xai-audio-transcription.title'),
  description: 'Grok Native - Real-time access to X/Twitter data',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.xai-audio-transcription.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
  icon: 'i-lobe-icons:xai',
  business: () => ({
    consoleUrl: 'https://console.x.ai/',
  }),

  fields: xaiAudioTranscriptionFields,

  createProvider(config) {
    return merge(
      createModelProvider({ apiKey: config.apiKey, baseURL: config.baseUrl! }),
      createTranscriptionProvider({ apiKey: config.apiKey, baseURL: config.baseUrl! }),
    )
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'grok-2-transcribe',
        name: 'Grok 2 Transcribe',
        provider: 'xai-audio-transcription',
        description: 'xAI Grok speech-to-text model',
        contextLength: 0,
        deprecated: false,
      },
    ],
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
    }),
  },
  capabilities: {
    transcription: {
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    },
  },
})
