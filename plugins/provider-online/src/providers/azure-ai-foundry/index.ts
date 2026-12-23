import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createAzure } from '@xsai-ext/providers/special/create'

import { apiKeyField, providerTextField } from '../../fields'
import { defineProvider } from '../registry'

export interface AzureAIFoundryConfig {
  apiKey?: string
  resourceName?: string
  modelId?: string
  apiVersion?: string
}

const azureAIFoundryFields = {
  apiKey: apiKeyField,
  resourceName: providerTextField('azure-ai-foundry', 'resource-name'),
  modelId: providerTextField('azure-ai-foundry', 'model-id'),
  apiVersion: providerTextField('azure-ai-foundry', 'api-version', { section: 'advanced' }),
} satisfies ProviderFormFields<AzureAIFoundryConfig>

export const providerAzureAIFoundry = defineProvider<AzureAIFoundryConfig>({
  id: 'azure-ai-foundry',
  order: 17,
  name: 'Azure AI Foundry',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.azure-ai-foundry.title'),
  description: 'azure.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.azure-ai-foundry.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:microsoft',

  fields: azureAIFoundryFields,

  createProvider(config) {
    return createAzure({
      apiKey: async () => (config.apiKey ?? '').trim(),
      resourceName: (config.resourceName ?? '').trim(),
      apiVersion: config.apiVersion?.trim(),
    })
  },

  extraMethods: {
    listModels: async (config) => {
      // The deployed model is part of the config, not a catalog the service reports.
      const modelId = config.modelId ?? ''
      if (!modelId)
        return []

      return [
{
  id: modelId,
  name: modelId,
  provider: 'azure-ai-foundry',
  description: '',
  contextLength: 0,
  deprecated: false,
} satisfies ModelInfo,
      ]
    },
  },
  validationRequiredWhen(config) {
    return !!config.apiKey?.trim() || !!config.resourceName?.trim() || !!config.modelId?.trim()
  },
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'azure-ai-foundry:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config) => {
          const errors: Array<{ error: unknown }> = []
          const apiKey = typeof config.apiKey === 'string'
            ? config.apiKey.trim()
            : ''
          const resourceName = typeof config.resourceName === 'string'
            ? config.resourceName.trim()
            : ''
          const modelId = typeof config.modelId === 'string'
            ? config.modelId.trim()
            : ''

          if (!apiKey) {
            errors.push({
              error: new Error('API key is required.'),
            })
          }
          if (!resourceName) {
            errors.push({
              error: new Error('Resource name is required.'),
            })
          }
          if (!modelId) {
            errors.push({
              error: new Error('Model ID is required.'),
            })
          }

          return {
            errors,
            reason: errors.length > 0
              ? errors.map(item => (item.error as Error).message).join(', ')
              : '',
            reasonKey: '',
            valid: errors.length === 0,
          }
        },
      }),
    ],
  },
})
