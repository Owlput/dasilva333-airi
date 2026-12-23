import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createOllama } from '@xsai-ext/providers/create'

import { baseUrlField, headersField } from '../../fields'
import { defineProvider } from '../registry'

/**
 * vLLM's OpenAI-compatible chat endpoint. `baseUrl` is the required variable; the
 * client is `createOllama`, which follows the same local-endpoint conventions.
 */
export interface VllmConfig {
  baseUrl?: string
  headers?: Record<string, string>
}

const vllmFields = {
  baseUrl: baseUrlField(),
  headers: headersField,
} satisfies ProviderFormFields<VllmConfig>

export const providerVllm = defineProvider<VllmConfig>({
  id: 'vllm',
  name: 'vLLM',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.vllm.title'),
  description: 'High-Efficiency Serving - Industry standard for high-throughput local model serving and self-hosting',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.vllm.description'),
  tasks: ['text-generation'],
  iconColor: 'i-lobe-icons:vllm',
  business: () => ({
    pricing: 'free',
    deployment: 'local',
  }),

  fields: vllmFields,

  createProvider(config) {
    const baseUrl = typeof config.baseUrl === 'string'
      ? config.baseUrl.trim()
      : ''
    return createOllama(baseUrl)
  },

  extraMethods: {
    // The served model set is whatever the operator loaded, so this is a starting
    // catalogue rather than a discovery endpoint.
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'llama-2-7b',
        name: 'Llama 2 (7B)',
        provider: 'vllm',
        description: 'Meta\'s Llama 2 7B parameter model',
        contextLength: 4096,
      },
      {
        id: 'llama-2-13b',
        name: 'Llama 2 (13B)',
        provider: 'vllm',
        description: 'Meta\'s Llama 2 13B parameter model',
        contextLength: 4096,
      },
      {
        id: 'llama-2-70b',
        name: 'Llama 2 (70B)',
        provider: 'vllm',
        description: 'Meta\'s Llama 2 70B parameter model',
        contextLength: 4096,
      },
      {
        id: 'mistral-7b',
        name: 'Mistral (7B)',
        provider: 'vllm',
        description: 'Mistral AI\'s 7B parameter model',
        contextLength: 8192,
      },
      {
        id: 'mixtral-8x7b',
        name: 'Mixtral (8x7B)',
        provider: 'vllm',
        description: 'Mistral AI\'s Mixtral 8x7B MoE model',
        contextLength: 32768,
      },
      {
        id: 'custom',
        name: 'Custom Model',
        provider: 'vllm',
        description: 'Specify a custom model name',
        contextLength: 0,
      },
    ],
  },

  // A self-hosted endpoint has no credential to gate on: the base URL is the whole
  // configuration, so validating always means probing it.
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'vllm:check-reachable',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-connectivity.title'),
        validator: async (rawConfig) => {
          const config = rawConfig as VllmConfig
          const baseUrl = typeof config.baseUrl === 'string'
            ? config.baseUrl.trim()
            : ''

          if (!baseUrl) {
            return {
              errors: [
                {
                  error: new Error('Base URL is required.'),
                },
              ],
              reason: 'Base URL is required. Default to http://localhost:8000/v1/ for vLLM.',
              reasonKey: '',
              valid: false,
            }
          }

          let parsed: URL
          try {
            parsed = new URL(baseUrl)
          }
          catch {
            return {
              errors: [
                {
                  error: new Error('Base URL is invalid. It must be an absolute URL.'),
                },
              ],
              reason: 'Base URL is invalid. It must be an absolute URL.',
              reasonKey: '',
              valid: false,
            }
          }

          if (parsed.host.length === 0) {
            return {
              errors: [
                {
                  error: new Error('Base URL is not absolute. Try to include a scheme (http:// or https://).'),
                },
              ],
              reason: 'Base URL is not absolute. Try to include a scheme (http:// or https://).',
              reasonKey: '',
              valid: false,
            }
          }

          const modelsUrl = baseUrl.endsWith('/')
            ? `${baseUrl}models`
            : `${baseUrl}/models`

          try {
            const response = await fetch(modelsUrl, { headers: config.headers })
            if (!response.ok) {
              const reason = `vLLM returned non-ok status code: ${response.statusText}`
              return {
                errors: [
                  {
                    error: new Error(reason),
                  },
                ],
                reason,
                reasonKey: '',
                valid: false,
              }
            }

            return {
              errors: [],
              reason: '',
              reasonKey: '',
              valid: true,
            }
          }
          catch (error) {
            const reason = `Failed to reach vLLM, error: ${String(error)} occurred.`
            return {
              errors: [
                { error },
              ],
              reason,
              reasonKey: '',
              valid: false,
            }
          }
        },
      }),
    ],
  },
})
