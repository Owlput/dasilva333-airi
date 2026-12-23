import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createModelProvider, createSpeechProvider, merge } from '@xsai-ext/providers/utils'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://api.cometapi.com/v1/'

export interface CometApiSpeechConfig {
  apiKey?: string
  baseUrl?: string
}

const cometApiSpeechFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<CometApiSpeechConfig>

function resolveBaseUrl(config: CometApiSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
  return raw.endsWith('/')
    ? raw
    : `${raw}/`
}

export const providerCometApiSpeech = defineProvider<CometApiSpeechConfig>({
  id: 'comet-api-speech',
  name: 'CometAPI Speech',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api.title'),
  description: 'Unified Speech Gateway - Hosted speech models through Comet API',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.comet-api-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:cometapi',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: cometApiSpeechFields,

  // Model discovery plus the OpenAI speech surface.
  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseURL = resolveBaseUrl(config)

    return merge(
      createModelProvider({ apiKey, baseURL }),
      createSpeechProvider({ apiKey, baseURL }),
    )
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['model_list'],
    }),
  },
})
