import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createMistral } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface MistralConfig {
  apiKey?: string
  baseUrl?: string
}

const mistralFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.mistral.ai/v1/'),
} satisfies ProviderFormFields<MistralConfig>

export const providerMistralAI = defineProvider<MistralConfig>({
  id: 'mistral-ai',
  name: 'Mistral',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.mistral.title'),
  description: 'European Open-Weights - High-efficiency, low-latency models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.mistral.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:mistral',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://console.mistral.ai/api-keys/',
  }),
  iconColor: 'i-lobe-icons:mistral-color',

  fields: mistralFields,

  createProvider(config) {
    return createMistral(config.apiKey ?? '', config.baseUrl)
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
