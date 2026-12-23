import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

export interface OpenAIAudioTranscriptionConfig {
  apiKey?: string
  baseUrl?: string
}

const openaiAudioTranscriptionFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField('https://api.openai.com/v1/'),
} satisfies ProviderFormFields<OpenAIAudioTranscriptionConfig>

export const providerOpenAIAudioTranscription = defineProvider<OpenAIAudioTranscriptionConfig>({
  id: 'openai-audio-transcription',
  // The catalog calls this vendor "openai"; the task keeps it apart from the chat provider.
  vendorAliases: ['openai'],
  name: 'OpenAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai.title'),
  description: 'Industry Standard - Reliable and widely compatible Whisper API',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai-audio-transcription.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
  ],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    consoleUrl: 'https://platform.openai.com/api-keys',
  }),

  fields: openaiAudioTranscriptionFields,

  createProvider(config) {
    return createOpenAI(config.apiKey ?? '', config.baseUrl)
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'gpt-4o-transcribe',
        name: 'GPT-4o Transcribe',
        provider: 'openai-audio-transcription',
        description: 'High-quality transcription model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'gpt-4o-mini-transcribe',
        name: 'GPT-4o Mini Transcribe',
        provider: 'openai-audio-transcription',
        description: 'Faster, cost-effective transcription model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'gpt-4o-mini-transcribe-2025-12-15',
        name: 'GPT-4o Mini Transcribe (2025-12-15)',
        provider: 'openai-audio-transcription',
        description: 'GPT-4o Mini Transcribe snapshot from 2025-12-15',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'whisper-1',
        name: 'Whisper-1',
        provider: 'openai-audio-transcription',
        description: 'Powered by our open source Whisper V2 model',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'gpt-4o-transcribe-diarize',
        name: 'GPT-4o Transcribe Diarize',
        provider: 'openai-audio-transcription',
        description: 'Transcription with speaker diarization',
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
      checks: ['connectivity'],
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
