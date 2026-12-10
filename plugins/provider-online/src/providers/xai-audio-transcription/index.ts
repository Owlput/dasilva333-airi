import type { ModelInfo } from '../../types'

import { createModelProvider, createTranscriptionProvider, merge } from '@xsai-ext/providers/utils'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const xaiAudioTranscriptionConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default('https://api.x.ai/v1/'),
})

type XaiAudioTranscriptionConfig = z.input<typeof xaiAudioTranscriptionConfigSchema>

export const providerXAIAudioTranscription = defineProvider<XaiAudioTranscriptionConfig>({
  id: 'xai-audio-transcription',
  name: 'xAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.xai-audio-transcription.title'),
  description: 'Grok Native - Real-time access to X/Twitter data',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.xai-audio-transcription.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'],
  icon: 'i-lobe-icons:xai',
  business: () => ({
    consoleUrl: 'https://console.x.ai/',
  }),

  createProviderConfig: ({ t }) => xaiAudioTranscriptionConfigSchema.extend({
    apiKey: xaiAudioTranscriptionConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: xaiAudioTranscriptionConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),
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
