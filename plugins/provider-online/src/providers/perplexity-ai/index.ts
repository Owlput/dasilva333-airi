import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createPerplexity } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface PerplexityConfig {
  apiKey?: string
  baseUrl?: string
}

const perplexityFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.perplexity.ai/'),
} satisfies ProviderFormFields<PerplexityConfig>

export const providerPerplexityAI = defineProvider<PerplexityConfig>({
  id: 'perplexity-ai',
  name: 'Perplexity',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.perplexity.title'),
  description: 'Search-Augmented - Real-time web-connected intelligence',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.perplexity.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:perplexity',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://www.perplexity.ai/settings/api',
  }),
  iconColor: 'i-lobe-icons:perplexity-color',

  fields: perplexityFields,

  createProvider(config) {
    return createPerplexity(config.apiKey ?? '', config.baseUrl)
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  extraMethods: {
    async listModels() {
      return [
        {
          id: 'sonar',
          name: 'Sonar',
          provider: 'perplexity-ai',
          description: 'Lightweight, cost-effective search model with grounding.',
          contextLength: 127072,
        },
        {
          id: 'sonar-pro',
          name: 'Sonar Pro',
          provider: 'perplexity-ai',
          description: 'Advanced search offering with grounding, supporting complex queries and follow-ups.',
          contextLength: 200000,
        },
        {
          id: 'sonar-reasoning-pro',
          name: 'Sonar Reasoning Pro',
          provider: 'perplexity-ai',
          description: 'Precise reasoning offering with Chain of Thought (CoT).',
          contextLength: 127072,
        },
        {
          id: 'sonar-deep-research',
          name: 'Sonar Deep Research',
          provider: 'perplexity-ai',
          description: 'Expert-level research model conducting exhaustive searches and generating comprehensive reports.',
          contextLength: 200000,
        },
      ] satisfies ModelInfo[]
    },
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
    }),
  },
})
