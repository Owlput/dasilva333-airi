import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createNovita } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface NovitaConfig {
  apiKey?: string
  baseUrl?: string
}

const novitaFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.novita.ai/openai/'),
} satisfies ProviderFormFields<NovitaConfig>

export const providerNovitaAI = defineProvider<NovitaConfig>({
  id: 'novita-ai',
  name: 'Novita',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.novita.title'),
  description: 'Scalable Cloud - 10,000+ models with ultra-fast, low-latency inference',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.novita.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:novita',
  iconColor: 'i-lobe-icons:novita-color',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://novita.ai/dashboard/key-management',
  }),

  fields: novitaFields,

  createProvider(config) {
    return createNovita(config.apiKey ?? '', config.baseUrl)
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
