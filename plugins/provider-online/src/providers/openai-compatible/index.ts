import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenAICompatibleConfig {
  apiKey?: string
  baseUrl?: string
}

const openAICompatibleFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.openai.com/v1'),
} satisfies ProviderFormFields<OpenAICompatibleConfig>

export const providerOpenAICompatible = defineProvider<OpenAICompatibleConfig>({
  id: 'openai-compatible',
  // This is the provider that serves any vendor speaking the OpenAI wire format.
  provides: [PROVIDER_SERVICES.genericOpenAiEndpoint],
  vendorAliases: ['ollama', 'custom-endpoint'],
  order: 4,
  name: 'OpenAI Compatible',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai-compatible.title'),
  description: 'Bring Your Own Endpoint - Connect any OpenAI-style API or self-hosted gateway',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai-compatible.description'),
  tasks: ['chat', 'vision'],
  // The endpoint names its own models, so the model is a typed string, not a choice.
  capabilities: { acceptsUnlistedVoiceIds: true },
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: openAICompatibleFields,

  /** Configuring this vendor is enough to count the app as set up. */
  essential: true,
  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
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
