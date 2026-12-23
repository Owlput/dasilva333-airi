import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface DeepgramTranscriptionConfig {
  apiKey?: string
  baseUrl?: string
}

const deepgramTranscriptionFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.deepgram.com/v1/openai/'),
} satisfies ProviderFormFields<DeepgramTranscriptionConfig>

export const providerDeepgramTranscription = defineProvider<DeepgramTranscriptionConfig>({
  id: 'deepgram-transcription',
  // The catalog calls this vendor "deepgram".
  vendorAliases: ['deepgram'],
  name: 'Deepgram STT (Nova)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-transcription.title'),
  description: '50 Hours Free for New Signups - Ultra-fast, high-accuracy real-time transcription',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-transcription.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
  icon: 'i-simple-icons:deepgram',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    beginnerRecommended: true,
    consoleUrl: 'https://console.deepgram.com/',
  }),

  // Deepgram's own host serves the OpenAI-shaped `/audio/transcriptions` route.
  fields: deepgramTranscriptionFields,

  /** The two transcription models the vendor documents for this endpoint. */
  taskModels: {
    hearing: [
      { id: 'nova-2', name: 'Nova-2' },
      { id: 'nova-2-general', name: 'Nova-2 General' },
    ],
  },

  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
  },

  /**
   * Deepgram's own `/listen` route takes the clip as the request body with a `Token`
   * header, which the shared transcription path does not express. The request shape is
   * this vendor's, so it lives here rather than in the hearing store.
   */
  transcribeAudio: async ({ file, model, config, signal }) => {
    let baseUrl = (config.baseUrl as string) || 'https://api.deepgram.com/v1/'
    if (baseUrl.includes('/openai')) {
      baseUrl = baseUrl.replace(/\/openai\/?$/, '')
      if (!baseUrl.endsWith('/'))
        baseUrl += '/'
    }

    const res = await fetch(`${baseUrl}listen?model=${model}&smart_format=true`, {
      method: 'POST',
      headers: {
        'Authorization': `Token ${config.apiKey}`,
        'Content-Type': file.type || 'audio/webm',
      },
      body: await file.arrayBuffer(),
      signal,
    })

    if (!res.ok)
      throw new Error(`Deepgram API error: ${res.status} ${res.statusText}`)

    const data = await res.json()
    return { text: data.results?.channels?.[0]?.alternatives?.[0]?.transcript || '' }
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'nova-3',
        name: 'Nova 3',
        provider: 'deepgram-transcription',
        description: 'Latest high-accuracy STT model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'nova-2',
        name: 'Nova 2',
        provider: 'deepgram-transcription',
        description: 'Previous generation Nova model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'nova-2-general',
        name: 'Nova 2 (General)',
        provider: 'deepgram-transcription',
        description: 'General purpose Nova 2 STT model',
        contextLength: 0,
        deprecated: false,
      },
    ],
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
    transcription: {
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    },
  },
})
