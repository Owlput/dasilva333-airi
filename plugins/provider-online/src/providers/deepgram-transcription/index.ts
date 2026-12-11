import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface DeepgramTranscriptionConfig {
  apiKey?: string
  baseUrl?: string
}

const deepgramTranscriptionFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.deepgram.com/v1/openai/'),
} satisfies ProviderFormFields<DeepgramTranscriptionConfig>

export const providerDeepgramTranscription = defineProvider<DeepgramTranscriptionConfig>({
  id: 'deepgram-transcription',
  name: 'Deepgram STT (Nova)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-transcription.title'),
  description: '50 Hours Free for New Signups - Ultra-fast, high-accuracy real-time transcription',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-transcription.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'],
  icon: 'i-simple-icons:deepgram',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    beginnerRecommended: true,
    consoleUrl: 'https://console.deepgram.com/',
  }),

  // Deepgram's own host serves the OpenAI-shaped `/audio/transcriptions` route.
  fields: deepgramTranscriptionFields,

  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'nova-3',
        name: 'Nova 3',
        provider: 'deepgram-transcription',
        description: 'Latest high-accuracy STT model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'nova-2',
        name: 'Nova 2',
        provider: 'deepgram-transcription',
        description: 'Previous generation Nova model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'nova-2-general',
        name: 'Nova 2 (General)',
        provider: 'deepgram-transcription',
        description: 'General purpose Nova 2 STT model',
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
      checks: [],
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
