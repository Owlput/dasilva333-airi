import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createTogetherAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface TogetherConfig {
  apiKey?: string
  baseUrl?: string
}

const togetherFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.together.xyz/v1/'),
} satisfies ProviderFormFields<TogetherConfig>

export const providerTogetherAI = defineProvider<TogetherConfig>({
  id: 'together-ai',
  name: 'Together.ai',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.together.title'),
  description: 'Open Model Fast Lane - Cost-effective access to fast open-source inference',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.together.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:together',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://api.together.ai/settings/api-keys',
  }),
  iconColor: 'i-lobe-icons:together-color',

  fields: togetherFields,

  createProvider(config) {
    return createTogetherAI(config.apiKey ?? '', config.baseUrl)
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
