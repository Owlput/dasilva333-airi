import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createChatProvider, createEmbedProvider, createModelProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface AI302Config {
  apiKey?: string
  baseUrl?: string
}

const ai302Fields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.302.ai/v1/'),
} satisfies ProviderFormFields<AI302Config>

export const provider302AI = defineProvider<AI302Config>({
  id: '302-ai',
  order: 7,
  name: '302.AI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.302-ai.title'),
  description: 'Resource Hub - Pay-as-you-go access to all major AI brands',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.302-ai.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:ai302',
  iconColor: 'i-lobe-icons:ai302-color',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://302.ai',
  }),

  fields: ai302Fields,

  createProvider(config) {
    const apiKey = config.apiKey ?? ''
    return merge(
      createChatProvider({ apiKey, baseURL: config.baseUrl! }),
      createEmbedProvider({ apiKey, baseURL: config.baseUrl! }),
      createModelProvider({ apiKey, baseURL: config.baseUrl! }),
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
})
