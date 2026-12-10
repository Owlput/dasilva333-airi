import type { ModelInfo, VoiceInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://api.openai.com/v1/'

// tts-1 and tts-1-hd accept nine voices; the gpt-4o-mini-tts family accepts all
// thirteen. OpenAI has no endpoint that lists voices, so the catalog is fixed here.
// https://platform.openai.com/docs/api-reference/audio/createSpeech
const tts1VoiceIds = ['alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer']
const gpt4oMiniVoiceIds = ['ballad', 'verse', 'marin', 'cedar']
const tts1CompatibleModels = ['tts-1', 'tts-1-hd', 'gpt-4o-mini-tts', 'gpt-4o-mini-tts-2025-12-15']
const gpt4oMiniCompatibleModels = ['gpt-4o-mini-tts', 'gpt-4o-mini-tts-2025-12-15']

const openAIAudioSpeechConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
})

type OpenAIAudioSpeechConfig = z.input<typeof openAIAudioSpeechConfigSchema>

function resolveBaseUrl(config: OpenAIAudioSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : defaultBaseUrl
  return raw.endsWith('/') ? raw : `${raw}/`
}

function toVoice(id: string, compatibleModels: string[]): VoiceInfo {
  return {
    id,
    name: id.charAt(0).toUpperCase() + id.slice(1),
    provider: 'openai-audio-speech',
    languages: [],
    compatibleModels,
  }
}

export const providerOpenAIAudioSpeech = defineProvider<OpenAIAudioSpeechConfig>({
  id: 'openai-audio-speech',
  name: 'OpenAI',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai.title'),
  description: 'Industry Standard - Reliable flagship TTS voices from OpenAI',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai-audio-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
    consoleUrl: 'https://platform.openai.com/api-keys',
  }),

  createProviderConfig: ({ t }) => openAIAudioSpeechConfigSchema.extend({
    apiKey: openAIAudioSpeechConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: openAIAudioSpeechConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    return createOpenAI(apiKey, resolveBaseUrl(config))
  },

  extraMethods: {
    listVoices: async (): Promise<VoiceInfo[]> => [
      ...tts1VoiceIds.map(id => toVoice(id, tts1CompatibleModels)),
      ...gpt4oMiniVoiceIds.map(id => toVoice(id, gpt4oMiniCompatibleModels)),
    ],
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'tts-1',
        name: 'TTS-1',
        provider: 'openai-audio-speech',
        description: 'Optimized for real-time text-to-speech tasks',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'tts-1-hd',
        name: 'TTS-1-HD',
        provider: 'openai-audio-speech',
        description: 'Higher fidelity audio output',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'gpt-4o-mini-tts',
        name: 'GPT-4o Mini TTS',
        provider: 'openai-audio-speech',
        description: 'GPT-4o Mini optimized for text-to-speech',
        contextLength: 0,
        deprecated: false,
      },
      {
        id: 'gpt-4o-mini-tts-2025-12-15',
        name: 'GPT-4o Mini TTS (2025-12-15)',
        provider: 'openai-audio-speech',
        description: 'GPT-4o Mini TTS snapshot from 2025-12-15',
        contextLength: 0,
        deprecated: false,
      },
    ],
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  // The app-shaped metadata asked for a speech ping here; the package has no
  // speech-synthesis check, so the nearest equivalent — an HTTP probe of the base URL —
  // is what runs. It still fails for a wrong key or an unreachable host.
  validators: {
    ...createOpenAICompatibleValidators({
      checks: ['connectivity'],
    }),
  },
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
