import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createMoonshotai } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface MoonshotConfig {
  apiKey?: string
  baseUrl?: string
}

const moonshotFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.moonshot.ai/v1/'),
} satisfies ProviderFormFields<MoonshotConfig>

export const providerMoonshotAI = defineProvider<MoonshotConfig>({
  id: 'moonshot-ai',
  name: 'Moonshot AI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.moonshot.title'),
  description: 'Long-Context Specialist - Kimi Chat with 256k context window',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.moonshot.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:moonshot',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
  }),

  fields: moonshotFields,

  createProvider(config) {
    return createMoonshotai(config.apiKey ?? '', config.baseUrl)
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
