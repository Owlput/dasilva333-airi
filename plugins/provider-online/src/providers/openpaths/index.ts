import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenPathsConfig {
  apiKey?: string
  baseUrl?: string
}

const openPathsFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://openpaths.io/v1'),
} satisfies ProviderFormFields<OpenPathsConfig>

export const providerOpenPaths = defineProvider<OpenPathsConfig>({
  id: 'openpaths',
  name: 'OpenPaths',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openpaths.title') || 'OpenPaths',
  description: 'openpaths.io',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openpaths.description') || 'openpaths.io',
  tasks: ['chat'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://openpaths.io',
  }),

  fields: openPathsFields,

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
