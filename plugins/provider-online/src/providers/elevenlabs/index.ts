import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { UnElevenLabsOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'
import { models } from './list-models'
import { createNativeElevenLabsProvider } from './native'

const elevenLabsBaseUrl = 'https://api.elevenlabs.io/v1/'

const defaultVoiceSettings = { similarityBoost: 0.75, stability: 0.5 }

/**
 * ElevenLabs config, flat: one variable per form control. `createProvider` assembles
 * the nested `voiceSettings` object the API expects.
 */
export interface ElevenLabsConfig {
  apiKey?: string
  baseUrl?: string
  pitch?: number
  speed?: number
  volume?: number
  style?: number
  stability?: number
  similarityBoost?: number
  useSpeakerBoost?: boolean
}

/**
 * Every accepted variable, with the control and the labels it needs. `satisfies`
 * fails to compile if a config variable is missing here or a key here is not in the config.
 */
const elevenLabsFields = {
  apiKey: {
    control: 'password',
    labelKey: 'settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label',
    descriptionKey: 'settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description',
    placeholderKey: 'settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder',
  },
  baseUrl: {
    control: 'text',
    labelKey: 'settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label',
    descriptionKey: 'settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description',
    placeholderKey: 'settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder',
    default: elevenLabsBaseUrl,
  },
  pitch: {
    control: 'range',
    labelKey: 'settings.pages.providers.common.fields.field.pitch.label',
    descriptionKey: 'settings.pages.providers.common.fields.field.pitch.description',
    min: -12,
    max: 12,
    step: 1,
  },
  speed: {
    control: 'range',
    labelKey: 'settings.pages.providers.common.fields.field.speed.label',
    descriptionKey: 'settings.pages.providers.common.fields.field.speed.description',
    min: 0.7,
    max: 1.2,
    step: 0.05,
    default: 1,
  },
  volume: {
    control: 'range',
    labelKey: 'settings.pages.providers.common.fields.field.volume.label',
    descriptionKey: 'settings.pages.providers.common.fields.field.volume.description',
    min: 0,
    max: 1,
    step: 0.05,
  },
  style: {
    control: 'range',
    labelKey: 'settings.pages.providers.provider.elevenlabs.fields.field.style.label',
    descriptionKey: 'settings.pages.providers.provider.elevenlabs.fields.field.style.description',
    min: 0,
    max: 1,
    step: 0.05,
  },
  stability: {
    control: 'range',
    labelKey: 'settings.pages.providers.provider.elevenlabs.fields.field.stability.label',
    descriptionKey: 'settings.pages.providers.provider.elevenlabs.fields.field.stability.description',
    min: 0,
    max: 1,
    step: 0.05,
    default: defaultVoiceSettings.stability,
  },
  // NOTICE: the locale key is spelled `simularity-boost`; renaming it would orphan
  // every translation, so the typo stays and is referenced as-is.
  similarityBoost: {
    control: 'range',
    labelKey: 'settings.pages.providers.provider.elevenlabs.fields.field.simularity-boost.label',
    descriptionKey: 'settings.pages.providers.provider.elevenlabs.fields.field.simularity-boost.description',
    min: 0,
    max: 1,
    step: 0.05,
    default: defaultVoiceSettings.similarityBoost,
  },
  useSpeakerBoost: {
    control: 'checkbox',
    labelKey: 'settings.pages.providers.provider.elevenlabs.fields.field.speaker-boost.label',
    descriptionKey: 'settings.pages.providers.provider.elevenlabs.fields.field.speaker-boost.description',
  },
} satisfies ProviderFormFields<ElevenLabsConfig>

interface ElevenLabsVoice {
  voice_id: string
  name: string
  preview_url?: string
  labels?: Record<string, string>
  fine_tuning?: { language?: string }
}

/**
 * The API's nested `voiceSettings`, assembled from the flat config variables.
 *
 * `pitch` and `volume` stay at the top level: they are request options the speech
 * runtime adds, not members of ElevenLabs' voice settings object.
 */
function voiceSettingsOf(config: ElevenLabsConfig): UnElevenLabsOptions['voiceSettings'] {
  return {
    similarityBoost: config.similarityBoost ?? defaultVoiceSettings.similarityBoost,
    stability: config.stability ?? defaultVoiceSettings.stability,
    speed: config.speed,
    style: config.style,
    useSpeakerBoost: config.useSpeakerBoost,
  }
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

  fields: elevenLabsFields,

  /** The synthesis models the vendor offers, so the picker does not hardcode them. */
  taskModels: {
    'text-to-speech': [
      { id: 'eleven_multilingual_v2', name: 'Multilingual v2' },
      { id: 'eleven_multilingual_v1', name: 'Multilingual v1' },
      { id: 'eleven_monolingual_v1', name: 'Monolingual v1' },
    ],
  },

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseUrl = (typeof config.baseUrl === 'string' && config.baseUrl.trim()
      ? config.baseUrl.trim()
      : elevenLabsBaseUrl).replace(/\/$/, '')

    // Bypasses the unspeech proxy: ElevenLabs' native API is called directly on every
    // platform, avoiding the HTTP 401s a shared proxy IP hits when rate-limited.
    return createNativeElevenLabsProvider(
      apiKey,
      baseUrl,
      voiceSettingsOf(config) as UnElevenLabsOptions['voiceSettings'],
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
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const baseUrl = (typeof config.baseUrl === 'string' && config.baseUrl.trim()
        ? config.baseUrl.trim()
        : elevenLabsBaseUrl).replace(/\/$/, '')

      // `GET /v1/voices` directly rather than through unspeech: its `listVoices()`
      // builds `{baseURL}/api/voices?provider=elevenlabs`, which does not exist on
      // api.elevenlabs.io.
      const response = await fetch(`${baseUrl}/voices`, {
        headers: { 'xi-api-key': apiKey },
      })
      if (!response.ok)
        throw new Error(`ElevenLabs voices: ${response.status} ${response.statusText}`)

      const { voices: raw } = await response.json() as { voices: ElevenLabsVoice[] }
      const voices = (raw ?? []).map(voice => ({
        id: voice.voice_id,
        name: voice.name,
        provider: 'elevenlabs',
        previewURL: voice.preview_url,
        languages: voice.fine_tuning?.language
          ? [
              { code: voice.fine_tuning.language, title: voice.fine_tuning.language },
            ]
          : [],
        gender: voice.labels?.gender,
      }))

      // Rearrange — move Aria & Bill range to the end
      const lo = Math.min(...['Aria', 'Bill'].map((name) => {
        const index = voices.findIndex(voice => voice.name.includes(name))
        return index !== -1
          ? index
          : voices.length - 1
      }))
      const hi = Math.max(...['Aria', 'Bill'].map((name) => {
        const index = voices.findIndex(voice => voice.name.includes(name))
        return index !== -1
          ? index
          : 0
      }))

      return [
        ...voices.slice(0, lo),
        ...voices.slice(hi + 1),
        ...voices.slice(lo, hi + 1),
      ]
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
