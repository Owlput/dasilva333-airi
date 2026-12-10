import { createModelProvider, createSpeechProvider, merge } from '@xsai-ext/providers/utils'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://api.cometapi.com/v1/'

const cometApiSpeechConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
})

type CometApiSpeechConfig = z.input<typeof cometApiSpeechConfigSchema>

function resolveBaseUrl(config: CometApiSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : defaultBaseUrl
  return raw.endsWith('/') ? raw : `${raw}/`
}

export const providerCometApiSpeech = defineProvider<CometApiSpeechConfig>({
  id: 'comet-api-speech',
  name: 'CometAPI Speech',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api.title'),
  description: 'Unified Speech Gateway - Hosted speech models through Comet API',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:cometapi',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => cometApiSpeechConfigSchema.extend({
    apiKey: cometApiSpeechConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: cometApiSpeechConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  // Same pair the app-shaped creator merged: model discovery plus the OpenAI speech
  // surface.
  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    const baseURL = resolveBaseUrl(config)

    return merge(
      createModelProvider({ apiKey, baseURL }),
      createSpeechProvider({ apiKey, baseURL }),
    )
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['model_list'],
    }),
  },
})
