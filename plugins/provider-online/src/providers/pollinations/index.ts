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
  tasks: ['chat', 'vision', 'image-generation'],
  icon: 'i-solar:cloud-bold',
  requiresCredentials: false,
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    consoleUrl: 'https://pollinations.ai',
  }),

  fields: pollinationsFields,

  /**
   * This vendor answers image requests at a plain URL, so the definition owns the shape of
   * that URL rather than leaving it in a component.
   */
  artistry: {
    imageUrl: ({ prompt, width = 1024, height = 1024, model, seed, apiKey }) => {
      const params = new URLSearchParams({
        width: String(width),
        height: String(height),
        seed: String(seed ?? Math.floor(Math.random() * 1_000_000)),
        nologo: 'true',
      })
      if (model)
        params.set('model', model)
      const headers: Record<string, string> = {}
      if (apiKey)
        headers.Authorization = `Bearer ${apiKey}`
      return {
        url: `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${params.toString()}`,
        headers,
      }
    },
  },

  /** The free text models the vendor routes to. */
  taskModels: {
    consciousness: [
      { id: 'openai', name: 'GPT-4o Mini (Pollinations)', description: 'Standard smart conversationalist' },
      { id: 'deepseek', name: 'DeepSeek V3 (Pollinations)', description: 'High-intelligence open weights' },
      { id: 'mistral', name: 'Mistral Small (Pollinations)', description: 'Snappy reasoning & instruction following' },
    ],
  },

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
