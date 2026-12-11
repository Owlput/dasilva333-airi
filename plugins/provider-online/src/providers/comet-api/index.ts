import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createChatProvider, createModelProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface CometApiConfig {
  apiKey?: string
  baseUrl?: string
}

const cometApiFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.cometapi.com/v1/'),
} satisfies ProviderFormFields<CometApiConfig>

export const providerCometAPI = defineProvider<CometApiConfig>({
  id: 'comet-api',
  name: 'CometAPI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api.title'),
  description: 'GenAI Observability - Free tier for model evaluation',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:cometapi',
  iconColor: 'i-lobe-icons:cometapi-color',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://cometapi.com',
  }),

  fields: cometApiFields,

  createProvider(config) {
    const apiKey = config.apiKey ?? ''
    return merge(
      createChatProvider({ apiKey, baseURL: config.baseUrl! }),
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
