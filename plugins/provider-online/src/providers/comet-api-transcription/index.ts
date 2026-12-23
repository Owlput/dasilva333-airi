import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createModelProvider, createTranscriptionProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface CometApiTranscriptionConfig {
  apiKey?: string
  baseUrl?: string
}

const cometApiTranscriptionFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.cometapi.com/v1/'),
} satisfies ProviderFormFields<CometApiTranscriptionConfig>

export const providerCometApiTranscription = defineProvider<CometApiTranscriptionConfig>({
  id: 'comet-api-transcription',
  name: 'CometAPI Transcription',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api.title'),
  description: 'Enterprise-grade cloud transcription',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api-transcription.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
  icon: 'i-lobe-icons:cometapi',
  business: () => ({
    consoleUrl: 'https://cometapi.com',
  }),

  fields: cometApiTranscriptionFields,

  // No static catalog: the vendor's live `/models` listing is the only source, and the
  // merged model provider below answers it without this definition naming models itself.
  createProvider(config) {
    return merge(
      createModelProvider({ apiKey: config.apiKey, baseURL: config.baseUrl! }),
      createTranscriptionProvider({ apiKey: config.apiKey, baseURL: config.baseUrl! }),
    )
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['model_list'],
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
