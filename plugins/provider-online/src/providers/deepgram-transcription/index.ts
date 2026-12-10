import type { ModelInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

// Deepgram exposes an OpenAI-shaped `/audio/transcriptions` compatibility route under
// its own host, which is why the default endpoint is not `api.openai.com`.
const deepgramTranscriptionConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default('https://api.deepgram.com/v1/openai/'),
})

type DeepgramTranscriptionConfig = z.input<typeof deepgramTranscriptionConfigSchema>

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

  createProviderConfig: ({ t }) => deepgramTranscriptionConfigSchema.extend({
    apiKey: deepgramTranscriptionConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: deepgramTranscriptionConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),
  createProvider(config) {
    return createOpenAI(config.apiKey, config.baseUrl)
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
