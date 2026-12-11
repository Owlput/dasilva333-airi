import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createChatProvider, createEmbedProvider, createModelProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface AIHubMixConfig {
  apiKey?: string
  baseUrl?: string
}

const aihubmixFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://aihubmix.com/v1/'),
} satisfies ProviderFormFields<AIHubMixConfig>

export const providerAIHubMix = defineProvider<AIHubMixConfig>({
  id: 'aihubmix',
  order: 1,
  name: 'AIHubMix',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.aihubmix.title'),
  description: 'Unified API Bridge - Versatile router aggregating major models into one endpoint',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.aihubmix.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:aihubmix',
  iconColor: 'i-lobe-icons:aihubmix-color',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://aihubmix.com',
  }),

  fields: aihubmixFields,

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
