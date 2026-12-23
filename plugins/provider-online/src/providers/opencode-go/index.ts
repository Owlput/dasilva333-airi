import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOpenAI } from '@xsai-ext/providers/create'
import { nanoid } from 'nanoid'

import { apiKeyField, baseUrlField } from '../../fields'
import { getProviderOnlineRuntime } from '../../runtime'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenCodeGoConfig {
  apiKey?: string
  baseUrl?: string
}

const openCodeGoFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://opencode.ai/zen/go/v1/'),
} satisfies ProviderFormFields<OpenCodeGoConfig>

function getFallbackSessionId(): string {
  if (typeof window !== 'undefined' && window.localStorage) {
    let id = window.localStorage.getItem('opencode_session_id')
    if (!id) {
      id = `airi-${nanoid()}`
      window.localStorage.setItem('opencode_session_id', id)
    }
    return id
  }
  return 'airi-default-session'
}

export function resolveOpenCodeSessionId(): string {
  // The app knows which chat session is on screen; a definition does not. Absent an
  // app-supplied id, a per-install id that survives reloads is the fallback.
  return getProviderOnlineRuntime().sessionId?.() ?? getFallbackSessionId()
}

export const providerOpenCodeGo = defineProvider<OpenCodeGoConfig>({
  id: 'opencode-go',
  name: 'OpenCode Go',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.opencode-go.title'),
  description: 'Developer API Platform - Plans start at $10 a month',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.opencode-go.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:openai-compatible',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://opencode.ai/go',
  }),

  fields: openCodeGoFields,
  createProvider(config) {
    const provider = createOpenAI(config.apiKey ?? '', config.baseUrl)

    const customFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      if (input instanceof Request) {
        input.headers.forEach((value, key) => {
          if (!headers.has(key)) {
            headers.set(key, value)
          }
        })
      }

      if (!headers.has('x-opencode-session')) {
        headers.set('x-opencode-session', resolveOpenCodeSessionId())
      }

      if (input instanceof Request) {
        return fetch(new Request(input, { headers }))
      }

      return fetch(input, { ...init, headers })
    }

    return {
      ...provider,
      chat: (...args: Parameters<typeof provider.chat>) => {
        const chatObj = provider.chat(...args)
        return {
          ...chatObj,
          headers: {
            ...chatObj.headers,
            'x-opencode-session': resolveOpenCodeSessionId(),
          },
          fetch: customFetch,
        }
      },
      model: (...args: Parameters<typeof provider.model>) => ({
        ...provider.model(...args),
        fetch: customFetch,
      }),
    }
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity', 'model_list'],
      additionalHeaders: {
        'x-opencode-session': resolveOpenCodeSessionId(),
      },
    }),
  },
})
