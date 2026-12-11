import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface AlibabaCloudConfig {
  apiKey?: string
  baseUrl?: string
}

const alibabaCloudFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://ws-xdvshc2who4vf72n.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1'),
} satisfies ProviderFormFields<AlibabaCloudConfig>

export const providerAlibabaCloud = defineProvider<AlibabaCloudConfig>({
  id: 'alibaba-cloud',
  name: 'Alibaba Cloud',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.alibaba-cloud.title'),
  description: 'Model Studio - Large-scale model service platform by Alibaba Cloud',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.alibaba-cloud.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:alibabacloud',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://bailian.console.aliyun.com/',
  }),

  fields: alibabaCloudFields,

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
