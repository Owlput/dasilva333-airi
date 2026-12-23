import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { System1Response } from '../../types'

import { createOpenRouter } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenRouterConfig {
  apiKey?: string
  baseUrl?: string
}

const openRouterFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://openrouter.ai/api/v1/'),
} satisfies ProviderFormFields<OpenRouterConfig>

export const providerOpenRouterAI = defineProvider<OpenRouterConfig>({
  id: 'openrouter-ai',
  order: 0,
  name: 'OpenRouter',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openrouter.title'),
  description: 'The Unified Interface - Access dozens of free & paid models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openrouter.description'),
  tasks: ['chat', 'vision', 'system1'],
  icon: 'i-lobe-icons:openrouter',

  fields: openRouterFields,

  /** Configuring this vendor is enough to count the app as set up. */
  essential: true,

  // The Decisions API serves a fixed pair of Jev classifiers, whatever else the vendor lists.
  taskModels: {
    system1: [
      { id: 'typesafe/jev-1.13', name: 'TypeSafe Jev 1.13 (Decisions)', description: 'TypeSafe Jev 1.13 fast cognitive classifier via OpenRouter Decisions API' },
      { id: 'typesafe/jev-latest', name: 'TypeSafe Jev Latest', description: 'Latest TypeSafe Jev release via OpenRouter Decisions API' },
    ],
  },

  createProvider(config) {
    const provider = createOpenRouter(config.apiKey ?? '', config.baseUrl)
    return Object.assign(provider, {
      systemOne: async (state: string | object, questions: Record<string, unknown>, model = 'typesafe/jev-1.13'): Promise<System1Response> => {
        let statePayload: string
        if (typeof state === 'string') {
          statePayload = state
        }
        else if (state && typeof state === 'object' && 'target_turn' in state) {
          const targetTurn = state.target_turn as { text?: string } | undefined
          statePayload = targetTurn?.text ?? JSON.stringify(state)
        }
        else {
          statePayload = JSON.stringify(state)
        }

        // Strict boundary: Under no circumstances allow non-Jev models in Decisions API
        const targetModel = model?.startsWith('typesafe/jev')
          ? model
          : 'typesafe/jev-1.13'

        const decisionsUrl = 'https://openrouter.ai/api/alpha/decisions'
        const res = await fetch(decisionsUrl, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': 'https://github.com/dasilva333/airi',
            'X-Title': 'AIRI System 1 Coprocessor',
          },
          body: JSON.stringify({
            model: targetModel,
            state: statePayload,
            questions,
          }),
        })

        if (!res.ok) {
          const errText = await res.text()
          throw new Error(`[OpenRouter Decisions] API error ${res.status}: ${errText}`)
        }

        return await res.json() as System1Response
      },
    })
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity', 'model_list'],
    }),
  },
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    beginnerRecommended: true,
    consoleUrl: 'https://openrouter.ai/keys',
  }),
})
