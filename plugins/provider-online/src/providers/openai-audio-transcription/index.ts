import type { ModelInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const openaiAudioTranscriptionConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default('https://api.openai.com/v1/'),
})

type OpenAIAudioTranscriptionConfig = z.input<typeof openaiAudioTranscriptionConfigSchema>

export const providerOpenAIAudioTranscription = defineProvider<OpenAIAudioTranscriptionConfig>({
  id: 'openai-audio-transcription',
  name: 'OpenAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai.title'),
  description: 'Industry Standard - Reliable and widely compatible Whisper API',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai-audio-transcription.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    consoleUrl: 'https://platform.openai.com/api-keys',
  }),

  createProviderConfig: ({ t }) => openaiAudioTranscriptionConfigSchema.extend({
    apiKey: openaiAudioTranscriptionConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: openaiAudioTranscriptionConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),
  createProvider(config) {
    return createOpenAI(config.apiKey, config.baseUrl)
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
