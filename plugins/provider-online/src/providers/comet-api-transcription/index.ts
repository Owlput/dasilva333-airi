import { createModelProvider, createTranscriptionProvider, merge } from '@xsai-ext/providers/utils'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const cometApiTranscriptionConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default('https://api.cometapi.com/v1/'),
})

type CometApiTranscriptionConfig = z.input<typeof cometApiTranscriptionConfigSchema>

export const providerCometApiTranscription = defineProvider<CometApiTranscriptionConfig>({
  id: 'comet-api-transcription',
  name: 'CometAPI Transcription',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api.title'),
  description: 'Enterprise-grade cloud transcription',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api-transcription.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'],
  icon: 'i-lobe-icons:cometapi',
  business: () => ({
    consoleUrl: 'https://cometapi.com',
  }),

  createProviderConfig: ({ t }) => cometApiTranscriptionConfigSchema.extend({
    apiKey: cometApiTranscriptionConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: cometApiTranscriptionConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),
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
