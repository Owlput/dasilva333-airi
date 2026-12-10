import type { ModelInfo } from '../../types'

import { createOllama } from '@xsai-ext/providers/create'
import { z } from 'zod'

import { defineProvider } from '../registry'

/**
 * vLLM speaks the OpenAI-compatible chat protocol on a server the user runs, so the
 * only thing to configure is where it listens.
 *
 * The client is `createOllama` rather than `createOpenAI` because vLLM is served
 * through the same local-endpoint conventions the app already uses for Ollama; the
 * historical behaviour is preserved deliberately.
 */
const vllmConfigSchema = z.object({
  baseUrl: z
    .string('Base URL'),
  headers: z
    .record(z.string(), z.string())
    .optional(),
})

type VllmConfig = z.input<typeof vllmConfigSchema>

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

  createProviderConfig: ({ t }) => vllmConfigSchema.extend({
    baseUrl: vllmConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : ''
    return createOllama(baseUrl)
  },

  extraMethods: {
    // The served model set is whatever the operator loaded, so this is a starting
    // catalogue rather than a discovery endpoint.
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'llama-2-7b', name: 'Llama 2 (7B)', provider: 'vllm', description: 'Meta\'s Llama 2 7B parameter model', contextLength: 4096 },
      { id: 'llama-2-13b', name: 'Llama 2 (13B)', provider: 'vllm', description: 'Meta\'s Llama 2 13B parameter model', contextLength: 4096 },
      { id: 'llama-2-70b', name: 'Llama 2 (70B)', provider: 'vllm', description: 'Meta\'s Llama 2 70B parameter model', contextLength: 4096 },
      { id: 'mistral-7b', name: 'Mistral (7B)', provider: 'vllm', description: 'Mistral AI\'s 7B parameter model', contextLength: 8192 },
      { id: 'mixtral-8x7b', name: 'Mixtral (8x7B)', provider: 'vllm', description: 'Mistral AI\'s Mixtral 8x7B MoE model', contextLength: 32768 },
      { id: 'custom', name: 'Custom Model', provider: 'vllm', description: 'Specify a custom model name', contextLength: 0 },
    ],
  },

  // A self-hosted endpoint has no credential to gate on: the base URL is the whole
  // configuration, so validating always means probing it.
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [({ t }) => ({
      id: 'vllm:check-reachable',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-connectivity.title'),
      validator: async (rawConfig) => {
        const config = rawConfig as VllmConfig
        const baseUrl = typeof config.baseUrl === 'string' ? config.baseUrl.trim() : ''

        if (!baseUrl) {
          return {
            errors: [{ error: new Error('Base URL is required.') }],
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
            errors: [{ error: new Error('Base URL is invalid. It must be an absolute URL.') }],
            reason: 'Base URL is invalid. It must be an absolute URL.',
            reasonKey: '',
            valid: false,
          }
        }

        if (parsed.host.length === 0) {
          return {
            errors: [{ error: new Error('Base URL is not absolute. Try to include a scheme (http:// or https://).') }],
            reason: 'Base URL is not absolute. Try to include a scheme (http:// or https://).',
            reasonKey: '',
            valid: false,
          }
        }

        const modelsUrl = baseUrl.endsWith('/') ? `${baseUrl}models` : `${baseUrl}/models`

        try {
          const response = await fetch(modelsUrl, { headers: config.headers })
          if (!response.ok) {
            const reason = `vLLM returned non-ok status code: ${response.statusText}`
            return { errors: [{ error: new Error(reason) }], reason, reasonKey: '', valid: false }
          }

          return { errors: [], reason: '', reasonKey: '', valid: true }
        }
        catch (error) {
          const reason = `Failed to reach vLLM, error: ${String(error)} occurred.`
          return { errors: [{ error }], reason, reasonKey: '', valid: false }
        }
      },
    })],
  },
})
