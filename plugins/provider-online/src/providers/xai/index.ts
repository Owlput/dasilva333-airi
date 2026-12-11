import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createXai } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface XAIConfig {
  apiKey?: string
  baseUrl?: string
}

const xaiFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.x.ai/v1/'),
} satisfies ProviderFormFields<XAIConfig>

export const providerXAI = defineProvider<XAIConfig>({
  id: 'xai',
  name: 'xAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.xai.title'),
  description: 'Grok Native - Real-time access to X/Twitter data',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.xai.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:xai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://console.x.ai/',
  }),

  fields: xaiFields,

  createProvider(config) {
    return createXai(config.apiKey ?? '', config.baseUrl)
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity', 'model_list'],
    }),
  },
})
