import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenAICompatibleConfig {
  apiKey?: string
  baseUrl?: string
}

const openAIFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.openai.com/v1'),
} satisfies ProviderFormFields<OpenAICompatibleConfig>

export const providerOpenAI = defineProvider<OpenAICompatibleConfig>({
  id: 'openai',
  // The catalog calls this vendor "openai"; the task keeps it apart from its audio sibling.
  vendorAliases: ['openai'],
  order: 5,
  name: 'OpenAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai.title'),
  description: 'Industry Standard - Reliable flagship models for chat, coding, and vision',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://platform.openai.com/api-keys',
  }),

  fields: openAIFields,

  /** One transcription model, listed so the hearing picker offers it without a request. */
  taskModels: {
    hearing: [
      { id: 'whisper-1', name: 'Whisper-1' },
    ],
  },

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
