import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createDeepSeek } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface DeepSeekConfig {
  apiKey?: string
  baseUrl?: string
}

const deepSeekFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.deepseek.com/'),
} satisfies ProviderFormFields<DeepSeekConfig>

export const providerDeepSeek = defineProvider<DeepSeekConfig>({
  id: 'deepseek',
  order: 4,
  name: 'DeepSeek',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.deepseek.title'),
  description: 'Value Leader - Strong reasoning and coding at aggressive pricing',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.deepseek.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:deepseek',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://platform.deepseek.com/api_keys',
  }),
  iconColor: 'i-lobe-icons:deepseek-color',

  fields: deepSeekFields,

  /** Configuring this vendor is enough to count the app as set up. */
  essential: true,

  createProvider(config) {
    return createDeepSeek(config.apiKey ?? '', config.baseUrl)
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
