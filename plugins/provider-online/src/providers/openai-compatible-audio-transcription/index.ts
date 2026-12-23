import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'
import { createOpenAI } from '@xsai-ext/providers/create'
import { listModels } from '@xsai/model'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenAICompatibleAudioTranscriptionConfig {
  apiKey?: string
  /** No default endpoint: this entry exists so the user can point transcription at any OpenAI-shaped implementation. */
  baseUrl?: string
}

const openaiCompatibleAudioTranscriptionFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(),
} satisfies ProviderFormFields<OpenAICompatibleAudioTranscriptionConfig>

interface RemoteModel {
  id: string
  name?: string
  display_name?: string
  description?: string
}

export const providerOpenAICompatibleAudioTranscription = defineProvider<OpenAICompatibleAudioTranscriptionConfig>({
  id: 'openai-compatible-audio-transcription',
  // This is the provider that transcribes for any vendor speaking the OpenAI wire format.
  provides: [PROVIDER_SERVICES.genericOpenAiEndpoint],
  name: 'OpenAI Compatible',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai-compatible.title'),
  description: 'Bring Your Own Endpoint - Custom OpenAI-compatible STT endpoint',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai-compatible-audio-transcription.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
  icon: 'i-lobe-icons:openai',

  fields: openaiCompatibleAudioTranscriptionFields,

  createProvider(config) {
    return createOpenAI(config.apiKey as string, config.baseUrl)
  },

  extraMethods: {
    // The endpoint is user-supplied, so the catalog can only be discovered live. Keep
    // only ids that name a transcription model: a general-purpose gateway will list its
    // chat models on the same `/models` endpoint.
    listModels: async (config): Promise<ModelInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      let baseUrl = typeof config.baseUrl === 'string'
        ? config.baseUrl.trim()
        : ''

      if (!baseUrl.endsWith('/'))
        baseUrl += '/'

      if (!apiKey || !baseUrl) {
        return []
      }

      try {
        const models = await listModels({
          apiKey,
          baseURL: baseUrl,
        }) as RemoteModel[]

        return models
          .filter((model) => {
            const modelId = model.id.toLowerCase()
            return modelId.includes('whisper') || modelId.includes('stt') || modelId.includes('asr') || modelId.includes('transcription')
          })
          .map(model => ({
            id: model.id,
            name: model.name || model.display_name || model.id,
            provider: 'openai-compatible-audio-transcription',
            description: model.description || '',
            contextLength: 0,
            deprecated: false,
          } satisfies ModelInfo))
      }
      catch {
        // An unreachable or unlistable endpoint is reported by the validators; the model
        // picker simply stays empty here.
        return []
      }
    },
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: [],
    }),
  },
  capabilities: {
    // This vendor takes any model name the endpoint accepts, so no list bounds it.
    acceptsUnlistedVoiceIds: true,
    transcription: {
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    },
  },
})
