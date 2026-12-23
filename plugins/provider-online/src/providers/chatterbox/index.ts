import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'

import { apiKeyField, baseUrlField } from '../../fields'
import { defineProvider } from '../registry'
import { isUrl, normalizeProviderBaseUrl, toProviderRootBaseUrl, toV1SpeechBaseUrl } from './helpers'

const defaultBaseUrl = 'http://127.0.0.1:8095/v1/'

interface ChatterboxVoice {
  id?: string
  voice_id?: string
  name?: string
  type?: string
  preview_url?: string
  preview_audio_url?: string
  gender?: string
  labels?: { gender?: string }
}

interface ChatterboxModel {
  id: string
  name?: string
  display_name?: string
  description?: string
  context_length?: number
}

export interface ChatterboxConfig {
  apiKey?: string
  baseUrl?: string
}

const chatterboxFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<ChatterboxConfig>

// The legacy identifier answers the same port as `airi-audio-server`, so it keeps the
// same optional local credential and base-URL-only config.
export const providerChatterbox = defineProvider<ChatterboxConfig>({
  id: 'chatterbox',
  name: 'Chatterbox (Legacy)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.chatterbox.title'),
  description: 'Legacy identifier for AIRI Audio Server - Supports tags, profiles, presets, and high-performance playback',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.chatterbox.description'),
  tasks: ['text-to-speech'],
  icon: 'i-solar:server-square-bold-duotone',
  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: false,
  }),

  fields: chatterboxFields,

  // The server normalises text itself, so the app sends the text as written.
  provides: [PROVIDER_SERVICES.ownTextPreprocessing],

  // The server answers a streaming synthesis request at this path under its base URL.
  speechStreamPath: 'audio/speech',

  // Same split as `airi-audio-server`: synthesis keeps the configured prefix (xsai
  // appends `audio/speech`), while discovery probes the explicit `/v1/` root.
  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseURL = normalizeProviderBaseUrl(config.baseUrl) || defaultBaseUrl

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: model => ({
        apiKey,
        baseURL,
        model,
      }),
    }

    return provider
  },

  extraMethods: {
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const apiBaseUrl = toV1SpeechBaseUrl(config.baseUrl)
      if (!apiBaseUrl)
        return []

      try {
        const response = await fetch(`${apiBaseUrl}voices`, {
          headers: apiKey
            ? { Authorization: `Bearer ${apiKey}` }
            : {},
        })
        if (!response.ok)
          return []

        const data = await response.json() as { voices?: ChatterboxVoice[] }
        const voices = Array.isArray(data?.voices)
          ? data.voices
          : []
        return voices.map(voice => ({
          id: voice.voice_id || voice.id || voice.name || '',
          name: voice.name || voice.voice_id || voice.id || '',
          provider: 'chatterbox',
          description: voice.type === 'cloned'
            ? 'Cloned reference voice'
            : (voice.type === 'virtual'
                ? 'Preset voice'
                : 'Native voice'),
          previewURL: voice.preview_url || voice.preview_audio_url,
          languages: [
            { code: 'en', title: 'English' },
          ],
          gender: voice.gender || voice.labels?.gender,
        }) satisfies VoiceInfo)
      }
      catch {
        return []
      }
    },
    listModels: async (config): Promise<ModelInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const apiBaseUrl = toV1SpeechBaseUrl(config.baseUrl)
      if (!apiBaseUrl) {
        return [
          {
            id: 'omnivoice-tts',
            name: 'OmniVoice Q8_0',
            provider: 'chatterbox',
            description: 'Zero-shot voice cloning & expression tags',
            contextLength: 0,
            deprecated: false,
          },
        ]
      }

      try {
        const response = await fetch(`${apiBaseUrl}models`, {
          headers: apiKey
            ? { Authorization: `Bearer ${apiKey}` }
            : {},
        })
        if (!response.ok)
          throw new Error(`HTTP ${response.status}`)

        const data = await response.json() as { data?: ChatterboxModel[] }
        const models = Array.isArray(data?.data)
          ? data.data
          : []
        if (models.length > 0) {
          return models.map(model => ({
            id: model.id,
            name: model.name || model.display_name || model.id,
            provider: 'chatterbox',
            description: model.description || 'Chatterbox speech generation',
            contextLength: model.context_length || 0,
            deprecated: false,
          }) satisfies ModelInfo)
        }
      }
      catch {
        // The engine may still be starting; the bundled catalog is returned instead.
      }

      return [
        {
          id: 'omnivoice-tts',
          name: 'OmniVoice Q8_0',
          provider: 'chatterbox',
          description: 'Chatterbox speech generation',
          contextLength: 0,
          deprecated: false,
        },
      ]
    },
  },

  // Always validated: the probe is the only thing that can tell the user whether the
  // local engine is reachable, and there is no credential to gate it on.
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'chatterbox:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config) => {
          const resolved = config as ChatterboxConfig
          const errors: Array<{ error: unknown }> = []
          const baseUrl = toV1SpeechBaseUrl(resolved.baseUrl)
          const rootBaseUrl = toProviderRootBaseUrl(resolved.baseUrl)
          const apiKey = typeof resolved.apiKey === 'string'
            ? resolved.apiKey.trim()
            : ''

          if (!baseUrl) {
            errors.push({
              error: new Error('Base URL is required'),
            })
          }
          else if (!isUrl(baseUrl)) {
            errors.push({
              error: new Error('Base URL is invalid. It must be an absolute URL.'),
            })
          }

          if (errors.length > 0) {
            return {
              errors,
              reason: errors.map(item => (item.error as Error).message).join(', '),
              reasonKey: '',
              valid: false,
            }
          }

          // The legacy server answers on any one of these; the first `ok` wins.
          const probeEndpoints = [
            rootBaseUrl
              ? `${rootBaseUrl}health`
              : null,
            baseUrl
              ? `${baseUrl}models`
              : null,
            baseUrl
              ? `${baseUrl}capabilities`
              : null,
            rootBaseUrl
              ? `${rootBaseUrl}chatterbox/capabilities`
              : null,
          ].filter((endpoint): endpoint is string => endpoint !== null)

          let lastError: Error | null = null
          for (const endpoint of probeEndpoints) {
            try {
              const response = await fetch(endpoint, {
                headers: apiKey
                  ? { Authorization: `Bearer ${apiKey}` }
                  : {},
              })
              if (response.ok) {
                return {
                  errors: [],
                  reason: '',
                  reasonKey: '',
                  valid: true,
                }
              }
              lastError = new Error(`HTTP ${response.status} from ${endpoint}`)
            }
            catch (error) {
              lastError = error instanceof Error
                ? error
                : new Error(String(error))
            }
          }

          const reason = `Capabilities check failed: ${lastError?.message || 'Server unreachable'}`
          return {
            errors: [
              {
                error: new Error(reason),
              },
            ],
            reason,
            reasonKey: '',
            valid: false,
          }
        },
      }),
    ],
  },
})
