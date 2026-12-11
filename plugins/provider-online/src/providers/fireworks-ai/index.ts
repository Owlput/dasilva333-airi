import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createFireworks } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface FireworksConfig {
  apiKey?: string
  baseUrl?: string
}

const fireworksFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.fireworks.ai/inference/v1/'),
} satisfies ProviderFormFields<FireworksConfig>

export const providerFireworksAI = defineProvider<FireworksConfig>({
  id: 'fireworks-ai',
  name: 'Fireworks.ai',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.fireworks.title'),
  description: 'Speed-Optimized - $1 free credit for premium model hosting',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.fireworks.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:fireworks',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://fireworks.ai/account/api-keys',
  }),
  iconColor: 'i-lobe-icons:fireworks-color',

  fields: fireworksFields,

  createProvider(config) {
    return createFireworks(config.apiKey ?? '', config.baseUrl)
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
