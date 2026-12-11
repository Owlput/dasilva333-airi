import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface ModelscopeConfig {
  apiKey?: string
  baseUrl?: string
}

const modelscopeFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api-inference.modelscope.cn/v1/'),
} satisfies ProviderFormFields<ModelscopeConfig>

export const providerModelScope = defineProvider<ModelscopeConfig>({
  id: 'modelscope',
  name: 'ModelScope',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.modelscope.title'),
  description: 'Open-Source Hub - 2k free daily API calls for open models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.modelscope.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:modelscope',
  iconColor: 'i-lobe-icons:modelscope-color',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    consoleUrl: 'https://modelscope.cn/my/mytoken',
  }),

  fields: modelscopeFields,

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
