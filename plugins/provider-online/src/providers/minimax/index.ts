import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createMinimax, createMinimaxCn } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface MinimaxCnConfig {
  apiKey?: string
  baseUrl?: string
}

const minimaxCnFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.minimaxi.com/v1/'),
} satisfies ProviderFormFields<MinimaxCnConfig>

export interface MinimaxGlobalConfig {
  apiKey?: string
  baseUrl?: string
}

const minimaxGlobalFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.minimax.io/v1/'),
} satisfies ProviderFormFields<MinimaxGlobalConfig>

const minimaxModels: ModelInfo[] = [
  {
    id: 'MiniMax-M2.5',
    name: 'MiniMax M2.5',
    provider: 'minimax',
    description: 'Top performance and cost-effectiveness for complex tasks',
  },
  {
    id: 'MiniMax-M2.5-highspeed',
    name: 'MiniMax M2.5 Highspeed',
    provider: 'minimax',
    description: 'M2.5 high-speed version with same quality',
  },
  {
    id: 'MiniMax-M2.1',
    name: 'MiniMax M2.1',
    provider: 'minimax',
    description: 'Strong multilingual programming capabilities',
  },
  {
    id: 'MiniMax-M2.1-highspeed',
    name: 'MiniMax M2.1 Highspeed',
    provider: 'minimax',
    description: 'M2.1 high-speed version with same quality',
  },
  {
    id: 'M2-her',
    name: 'MiniMax M2-her',
    provider: 'minimax',
    description: 'Specialized for roleplay and multi-turn dialogue',
  },
  {
    id: 'MiniMax-M2',
    name: 'MiniMax M2',
    provider: 'minimax',
    description: 'Designed for efficient coding and agent workflows',
  },
]

export const providerMinimax = defineProvider<MinimaxCnConfig>({
  id: 'minimax',
  name: 'MiniMax',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.minimax.title'),
  description: 'CN Flagship - Leading Chinese LLM with specialized roleplay and coding models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.minimax.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:minimax',
  iconColor: 'i-lobe-icons:minimax-color',

  fields: minimaxCnFields,

  createProvider(config) {
    return createMinimaxCn(config.apiKey ?? '', config.baseUrl)
  },

  extraMethods: {
    listModels: async () => minimaxModels,
  },
  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
    }),
  },
})

export const providerMinimaxGlobal = defineProvider<MinimaxGlobalConfig>({
  id: 'minimax-global',
  name: 'MiniMax Global',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.minimax-global.title'),
  description: 'Aggressive Pricing - High-performance LLMs at market-low rates',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.minimax-global.description'),
  tasks: ['chat'],
  icon: 'i-lobe-icons:minimax',
  iconColor: 'i-lobe-icons:minimax-color',

  fields: minimaxGlobalFields,

  createProvider(config) {
    return createMinimax(config.apiKey ?? '', config.baseUrl)
  },

  extraMethods: {
    listModels: async () => minimaxModels.map(m => ({ ...m, provider: 'minimax-global' })),
  },
  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
    }),
  },
})
