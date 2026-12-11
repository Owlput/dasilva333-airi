import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createZai } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators'
import { defineProvider } from '../registry'

export interface ZaiConfig {
  apiKey?: string
  baseUrl?: string
}

const zaiFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.z.ai/api/paas/v4'),
} satisfies ProviderFormFields<ZaiConfig>

export const providerZai = defineProvider<ZaiConfig>({
  id: 'zai',
  name: 'Z.ai',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.zai.title'),
  description: 'z.ai',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.zai.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:zai',

  fields: zaiFields,

  createProvider(config) {
    return createZai(config.apiKey ?? '', config.baseUrl)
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
