import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface GroqConfig {
  apiKey?: string
  baseUrl?: string
}

const groqFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.groq.com/openai/v1/'),
} satisfies ProviderFormFields<GroqConfig>

export const providerGroq = defineProvider<GroqConfig>({
  id: 'groq',
  name: 'Groq',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.groq.title'),
  description: 'Fastest on Earth - 400+ t/s via LPU (Free Tier available)',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.groq.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:groq',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://console.groq.com/keys',
  }),

  fields: groqFields,

  /** The two transcription models this endpoint serves. */
  taskModels: {
    hearing: [
      { id: 'whisper-large-v3', name: 'Whisper Large v3' },
      { id: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo' },
    ],
  },

  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['model_list'],
    }),
  },
})
