import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export const ATLASCLOUD_DEFAULT_BASE_URL = 'https://api.atlascloud.ai/v1'

export interface AtlasCloudConfig {
  apiKey?: string
  baseUrl?: string
}

const atlasCloudFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(ATLASCLOUD_DEFAULT_BASE_URL),
} satisfies ProviderFormFields<AtlasCloudConfig>

export const providerAtlasCloud = defineProvider<AtlasCloudConfig>({
  id: 'atlascloud',
  order: 5,
  name: 'Atlas Cloud',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.atlascloud.title') || 'Atlas Cloud',
  description: 'api.atlascloud.ai',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.atlascloud.description') || 'api.atlascloud.ai',
  tasks: ['chat'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://atlascloud.ai',
  }),

  fields: atlasCloudFields,

  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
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
