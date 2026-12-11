import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo, ProviderDefinition, ProviderInstance } from '../types'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../fields'
import { createOpenAICompatibleValidators } from '../validators/openai-compatible'
import { defineProvider } from './registry'

export interface ArkProviderConfig {
  apiKey?: string
  baseUrl?: string
}

export interface ArkModelSpec {
  id: string
  contextLength?: number
  deprecated?: boolean
  descriptionKey?: string
}

export interface ArkProviderDefinitionOptions {
  id: string
  order?: number
  name: string
  nameKey: string
  description: string
  descriptionKey: string
  modelPrefix: string
  defaultBaseUrl: string
  icon: string
  iconColor?: string
  models: ArkModelSpec[]
}

export function stripModelPrefix(modelId: string, modelPrefix: string) {
  return modelId.startsWith(modelPrefix)
    ? modelId.slice(modelPrefix.length)
    : modelId
}

export function createArkChatProviderDefinition(options: ArkProviderDefinitionOptions): ProviderDefinition<ArkProviderConfig> {
  const {
    id,
    order,
    name,
    nameKey,
    description,
    descriptionKey,
    modelPrefix,
    defaultBaseUrl,
    icon,
    iconColor,
    models,
  } = options

  return defineProvider<ArkProviderConfig>({
    id,
    order,
    name,
    nameLocalize: ({ t }) => t(nameKey) || name,
    description,
    descriptionLocalize: ({ t }) => t(descriptionKey) || description,
    tasks: ['chat', 'vision'],
    icon,
    iconColor,
    business: () => ({
      pricing: 'paid',
      deployment: 'cloud',
    }),

    fields: {
      apiKey: apiKeyField,
      baseUrl: baseUrlField(defaultBaseUrl),
    } satisfies ProviderFormFields<ArkProviderConfig>,
    createProvider(config) {
      const provider = createOpenAI(config.apiKey ?? '', config.baseUrl ?? defaultBaseUrl)
      const originalChat = provider.chat.bind(provider)

      return {
        ...provider,
        chat(model: string) {
          return originalChat(stripModelPrefix(model, modelPrefix))
        },
      }
    },

    extraMethods: {
      listModels: async (_config: ArkProviderConfig, _provider: ProviderInstance) => models.map((model) => {
        const modelInfo: ModelInfo = {
          id: `${modelPrefix}${model.id}`,
          name: model.id,
          provider: id,
        }
        if (model.contextLength !== undefined) {
          modelInfo.contextLength = model.contextLength
        }
        if (model.deprecated !== undefined) {
          modelInfo.deprecated = model.deprecated
        }
        return modelInfo
      }),
    },
    validationRequiredWhen(config) {
      return !!config.apiKey?.trim()
    },
    validators: {
      ...createOpenAICompatibleValidators({
        checks: ['connectivity', 'model_list'],
        normalizeModelId: modelId => stripModelPrefix(modelId, modelPrefix),
      }),
    },
  })
}
