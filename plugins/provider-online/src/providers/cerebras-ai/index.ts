import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createCerebras } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface CerebrasConfig {
  apiKey?: string
  baseUrl?: string
}

const cerebrasFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.cerebras.ai/v1/'),
} satisfies ProviderFormFields<CerebrasConfig>

export const providerCerebrasAI = defineProvider<CerebrasConfig>({
  id: 'cerebras-ai',
  name: 'Cerebras',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.cerebras.title'),
  description: '1M Free Tokens/Day - Insanely fast LPU inference',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.cerebras.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:cerebras',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://inference.cerebras.ai/',
  }),
  iconColor: 'i-lobe-icons:cerebras-color',

  fields: cerebrasFields,

  createProvider(config) {
    return createCerebras(config.apiKey ?? '', config.baseUrl)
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
