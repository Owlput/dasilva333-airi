import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface N1NConfig {
  apiKey?: string
  baseUrl?: string
}

const n1nFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.n1n.ai/v1'),
} satisfies ProviderFormFields<N1NConfig>

export const providerN1N = defineProvider<N1NConfig>({
  id: 'n1n',
  order: 9,
  name: 'n1n',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.n1n.title'),
  description: 'Enterprise Gateway - Unified billing for 500+ global models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.n1n.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://n1n.ai',
  }),

  fields: n1nFields,

  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity', 'model_list', 'chat_completions'],
    }),
  },
})
