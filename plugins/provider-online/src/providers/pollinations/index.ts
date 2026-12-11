import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface PollinationsConfig {
  apiKey?: string
  baseUrl?: string
}

const pollinationsFields = {
  apiKey: { ...apiKeyField, default: 'none' },
  baseUrl: baseUrlField('https://text.pollinations.ai/openai/'),
} satisfies ProviderFormFields<PollinationsConfig>

export const providerPollinations = defineProvider<PollinationsConfig>({
  id: 'pollinations',
  name: 'Pollinations AI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.pollinations.title'),
  description: 'Zero Friction Free - Open-source, no key required chat completions',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.pollinations.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-solar:cloud-bold',
  requiresCredentials: false,
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    consoleUrl: 'https://pollinations.ai',
  }),

  fields: pollinationsFields,

  /** The factory image backend: zero-key and free, so artistry works unconfigured. */
  defaults: { primaryFor: ['artistry'] },
  createProvider(config) {
    return createOpenAI(config.apiKey || 'none', config.baseUrl)
  },

  extraMethods: {
    listModels: async () => {
      return [
        {
          id: 'openai',
          name: 'openai',
          provider: 'pollinations',
          description: 'Pollinations Default OpenAI Model',
        },
        {
          id: 'openai-fast',
          name: 'openai-fast',
          provider: 'pollinations',
          description: 'Pollinations Fast OpenAI Model',
        },
      ]
    },
  },

  validationRequiredWhen() {
    return true
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
      skipApiKeyCheck: true,
    }),
  },
})
