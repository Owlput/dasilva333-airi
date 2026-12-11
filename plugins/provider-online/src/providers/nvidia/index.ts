import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { isStageTamagotchi } from '@proj-airi/stage-shared'
import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface NvidiaConfig {
  apiKey?: string
  baseUrl?: string
}

const nvidiaFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://integrate.api.nvidia.com/v1/'),
} satisfies ProviderFormFields<NvidiaConfig>

export const providerNvidia = defineProvider<NvidiaConfig>({
  id: 'nvidia',
  name: 'NVIDIA NIM',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.nvidia.title'),
  description: 'NIM Optimized - High-performance inference on NVIDIA GPU infrastructure',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.nvidia.description'),
  tasks: ['chat', 'vision'],
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://build.nvidia.com/',
  }),
  icon: 'i-simple-icons:nvidia',
  isAvailableBy: isStageTamagotchi,

  fields: nvidiaFields,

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
