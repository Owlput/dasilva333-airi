import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { createWorkersAI } from '@xsai-ext/providers/special/create'

import { apiKeyField, providerTextField } from '../../fields'
import { getProviderOnlineRuntime } from '../../runtime'
import { defineProvider } from '../registry'

export interface CloudflareWorkersAIConfig {
  apiKey?: string
  accountId?: string
}

const cloudflareWorkersAIFields = {
  apiKey: {
    ...apiKeyField,
    placeholderKey: 'settings.pages.providers.provider.cloudflare-workers-ai.fields.field.api-key.placeholder',
  },
  accountId: providerTextField('cloudflare-workers-ai', 'account-id'),
} satisfies ProviderFormFields<CloudflareWorkersAIConfig>

export const providerCloudflareWorkersAI = defineProvider<CloudflareWorkersAIConfig>({
  id: 'cloudflare-workers-ai',
  // The catalog calls this vendor "cloudflare".
  vendorAliases: ['cloudflare'],
  name: 'Cloudflare Workers AI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.cloudflare-workers-ai.title'),
  description: 'AI on the Edge - 10k free Neurons/day across many models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.cloudflare-workers-ai.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-simple-icons:cloudflare',
  iconColor: 'i-lobe-icons:cloudflare-color',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    consoleUrl: 'https://dash.cloudflare.com/',
  }),

  fields: cloudflareWorkersAIFields,

  // The app already holds a Cloudflare account session, so this provider can be configured
  // from it without the user pasting a key.
  provides: [PROVIDER_SERVICES.connectedAccount],

  /** The models the vendor offers on its free tier. */
  taskModels: {
    consciousness: [
      { id: '@cf/meta/llama-3.3-70b-instruct', name: 'Meta LLaMA 3.3 70B', description: 'Frontier capability, fast & versatile' },
      { id: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', name: 'DeepSeek R1 Distill 32B', description: 'Deep chain-of-thought reasoning' },
      { id: '@cf/zai-org/glm-4.7-flash', name: 'GLM-4.7 Flash', description: 'Fast thinking & bilingual dialogue' },
      { id: '@cf/qwen/qwen2.5-7b-instruct', name: 'Qwen 2.5 7B Instruct', description: 'Snappy everyday conversationalist' },
    ],
    vision: [
      { id: '@cf/meta/llama-4-scout-17b-16e-instruct', name: 'Llama 4 Scout 17B (CF)', description: 'Frontier 17B MoE (16 experts). Ultra-fast visual perception & high reasoning depth. 131k context.' },
      { id: '@cf/mistralai/mistral-small-3.1-24b-instruct', name: 'Mistral Small 3.1 24B (CF)', description: 'Deep conversational wit, high reasoning intelligence & in-character visual banter. 128k context.' },
      { id: '@cf/qwen/qwen3.8-27b', name: 'Qwen 3.8 27B (CF)', description: 'Alibaba Qwen visual reasoning with step-by-step visual chain-of-thought analysis. 32k context.' },
    ],
  },

  createProvider(config) {
    const baseAI = createWorkersAI(config.apiKey ?? '', config.accountId ?? '')
    const rawChat = baseAI.chat.bind(baseAI)

    // Chat provider that renews the OAuth token on 401 and retries once.
    baseAI.chat = (model: string) => {
      const chatConfig = rawChat(model)
      const originalFetch = (chatConfig.fetch ?? globalThis.fetch) as typeof globalThis.fetch

      chatConfig.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        let res = await originalFetch(input, init)

        // If Cloudflare returns 401 Unauthorized, ask the app to renew the token and retry.
        // The app owns both the OAuth tokens and the stored config, so it is the app that
        // persists the new value; this definition only retries with what it is handed.
        if (res.status === 401) {
          try {
            const refreshed = await getProviderOnlineRuntime().refreshCredential?.('cloudflare-workers-ai')
            if (refreshed) {
              const updatedHeaders = new Headers(init?.headers || {})
              updatedHeaders.set('Authorization', `Bearer ${refreshed}`)

              res = await originalFetch(input, {
                ...init,
                headers: updatedHeaders,
              })
            }
          }
          catch (refreshErr) {
            console.error('[CloudflareWorkersAI] Resilient OAuth refresh failed:', refreshErr)
          }
        }

        return res
      }

      return chatConfig
    }

    return baseAI
  },
  extraMethods: {
    listModels: async () => ([
      // Empirically verified Vision & Multimodal Models (Cloudflare Workers AI chat/completions compatible)
      {
        id: '@cf/meta/llama-4-scout-17b-16e-instruct',
        name: 'Llama 4 Scout 17B (CF)',
        provider: 'cloudflare-workers-ai',
        description: 'Frontier 17B MoE (16 experts). Ultra-fast visual perception & high reasoning depth.',
        contextLength: 131072,
        capabilities: ['chat', 'vision'],
      },
      {
        id: '@cf/mistralai/mistral-small-3.1-24b-instruct',
        name: 'Mistral Small 3.1 24B (CF)',
        provider: 'cloudflare-workers-ai',
        description: 'Deep conversational wit, high reasoning intelligence & in-character visual banter.',
        contextLength: 131072,
        capabilities: ['chat', 'vision'],
      },
      {
        id: '@cf/qwen/qwen3.8-27b',
        name: 'Qwen 3.8 27B (CF)',
        provider: 'cloudflare-workers-ai',
        description: 'Alibaba Qwen visual reasoning with step-by-step visual chain-of-thought analysis.',
        contextLength: 32768,
        capabilities: ['chat', 'vision'],
      },

      // Popular Chat & Reasoning Models
      {
        id: '@cf/meta/llama-3.3-70b-instruct',
        name: 'Meta LLaMA 3.3 70B',
        provider: 'cloudflare-workers-ai',
        description: 'Frontier capability, fast & versatile',
        contextLength: 131072,
        capabilities: ['chat'],
      },
      {
        id: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
        name: 'DeepSeek R1 Distill 32B',
        provider: 'cloudflare-workers-ai',
        description: 'Deep chain-of-thought reasoning',
        contextLength: 131072,
        capabilities: ['chat'],
      },
      {
        id: '@cf/zai-org/glm-4.7-flash',
        name: 'GLM-4.7 Flash',
        provider: 'cloudflare-workers-ai',
        description: 'Fast thinking & bilingual dialogue',
        contextLength: 131072,
        capabilities: ['chat'],
      },
      {
        id: '@cf/qwen/qwen2.5-7b-instruct',
        name: 'Qwen 2.5 7B Instruct',
        provider: 'cloudflare-workers-ai',
        description: 'Snappy everyday conversationalist',
        contextLength: 32768,
        capabilities: ['chat'],
      },
    ] satisfies ModelInfo[]),
  },
  validationRequiredWhen: (config) => {
    return !!config.apiKey && !!config.accountId
  },
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'cloudflare-workers-ai:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config) => {
          const errors: Array<{ error: unknown }> = []
          const apiKey = typeof config.apiKey === 'string'
            ? config.apiKey.trim()
            : ''
          const accountId = typeof config.accountId === 'string'
            ? config.accountId.trim()
            : ''

          if (!apiKey) {
            errors.push({
              error: new Error('API token is required.'),
            })
          }
          if (!accountId) {
            errors.push({
              error: new Error('Account ID is required.'),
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
