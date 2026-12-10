import type { UnElevenLabsOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'
import { models } from './list-models'
import { createNativeElevenLabsProvider } from './native'

const elevenLabsBaseUrl = 'https://api.elevenlabs.io/v1/'

const defaultVoiceSettings = { similarityBoost: 0.75, stability: 0.5 }

const voiceSettingsSchema = z.object({
  similarityBoost: z.number().default(defaultVoiceSettings.similarityBoost),
  speed: z.number().optional(),
  stability: z.number().default(defaultVoiceSettings.stability),
  style: z.number().optional(),
  useSpeakerBoost: z.boolean().optional(),
})

const elevenLabsConfigSchema = z.object({
  apiKey: z
    .string('API Key')
    .optional(),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(elevenLabsBaseUrl),
  voiceSettings: voiceSettingsSchema
    .default(defaultVoiceSettings),
})

type ElevenLabsConfig = z.input<typeof elevenLabsConfigSchema>

interface ElevenLabsVoice {
  voice_id: string
  name: string
  preview_url?: string
  labels?: Record<string, string>
  fine_tuning?: { language?: string }
}

export const providerElevenLabs = defineProvider<ElevenLabsConfig>({
  id: 'elevenlabs',
  name: 'ElevenLabs',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.elevenlabs.title'),
  description: 'Industry-Leading Realism - Unparalleled expressive neural voices (Premium Pricing)',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.elevenlabs.description'),
  tasks: ['text-to-speech'],
  icon: 'i-simple-icons:elevenlabs',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => elevenLabsConfigSchema.extend({
    apiKey: elevenLabsConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: elevenLabsConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    const baseUrl = (typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : elevenLabsBaseUrl).replace(/\/$/, '')

    // Bypasses the unspeech proxy: ElevenLabs' native API is called directly on
    // every platform. It now answers with `Access-Control-Allow-Origin: *`, and
    // going direct avoids the HTTP 401s users hit when a shared proxy IP is
    // rate-limited.
    return createNativeElevenLabsProvider(
      apiKey,
      baseUrl,
      (config.voiceSettings ?? defaultVoiceSettings) as UnElevenLabsOptions['voiceSettings'],
    )
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => models.map(model => ({
      id: model.model_id,
      name: model.name,
      provider: 'elevenlabs',
      description: model.description,
    })),
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
      const baseUrl = (typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : elevenLabsBaseUrl).replace(/\/$/, '')

      // `GET /v1/voices` directly rather than through unspeech: its `listVoices()`
      // builds `{baseURL}/api/voices?provider=elevenlabs`, which does not exist on
      // api.elevenlabs.io.
      const response = await fetch(`${baseUrl}/voices`, { headers: { 'xi-api-key': apiKey } })
      if (!response.ok)
        throw new Error(`ElevenLabs voices: ${response.status} ${response.statusText}`)

      const { voices: raw } = await response.json() as { voices: ElevenLabsVoice[] }
      const voices = (raw ?? []).map(voice => ({
        id: voice.voice_id,
        name: voice.name,
        provider: 'elevenlabs',
        previewURL: voice.preview_url,
        languages: voice.fine_tuning?.language
          ? [{ code: voice.fine_tuning.language, title: voice.fine_tuning.language }]
          : [],
        gender: voice.labels?.gender,
      }))

      // Rearrange — move Aria & Bill range to the end
      const lo = Math.min(...['Aria', 'Bill'].map((name) => {
        const index = voices.findIndex(voice => voice.name.includes(name))
        return index !== -1 ? index : voices.length - 1
      }))
      const hi = Math.max(...['Aria', 'Bill'].map((name) => {
        const index = voices.findIndex(voice => voice.name.includes(name))
        return index !== -1 ? index : 0
      }))

      return [...voices.slice(0, lo), ...voices.slice(hi + 1), ...voices.slice(lo, hi + 1)]
    },
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  // `checks: []` keeps this to the API key / base URL config check: ElevenLabs has
  // no chat completion or model list endpoint shaped like the OpenAI one, and a
  // 401 on `GET /models` would read as "reachable" to the connectivity check.
  validators: {
    ...createOpenAICompatibleValidators({ checks: [] }),
  },
  capabilities: {
    speech: {
      supportsSSML: true,
      supportsPitch: true,
    },
  },
})
