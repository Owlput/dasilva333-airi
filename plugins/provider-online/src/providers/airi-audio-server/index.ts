import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, SpeechCapabilitiesInfo, VoiceInfo } from '../../types'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'

import { apiKeyField, baseUrlField, speechFieldKey } from '../../fields'
import { defineProvider } from '../registry'
import { isUrl, normalizeProviderBaseUrl, toProviderRootBaseUrl, toV1SpeechBaseUrl } from './helpers'

const defaultBaseUrl = 'http://127.0.0.1:8095/v1/'

interface AudioServerVoice {
  id?: string
  voice_id?: string
  name?: string
  type?: string
  preview_url?: string
  preview_audio_url?: string
  gender?: string
  labels?: { gender?: string }
}

interface AudioServerModel {
  id: string
  name?: string
  display_name?: string
  description?: string
  context_length?: number
}

/**
 * What the bundled server can run, returned whenever `/v1/models` cannot answer. The
 * settings page is usually opened before the local engine has finished booting.
 */
const bundledModels: ModelInfo[] = [
  {
    id: 'omnivoice-tts',
    name: 'OmniVoice Q8_0 (Recommended)',
    provider: 'airi-audio-server',
    description: 'Zero-shot voice cloning & expression tags',
    contextLength: 0,
    deprecated: false,
  },
  {
    id: 'higgs-audio-tts',
    name: 'Higgs Audio v3 TTS Q8_0',
    provider: 'airi-audio-server',
    description: '46 Native paralinguistic emotion tags',
    contextLength: 0,
    deprecated: false,
  },
  {
    id: 'fish-audio-tts',
    name: 'Fish Audio S2 Pro Q8_0',
    provider: 'airi-audio-server',
    description: 'Fast streaming synthesis & cloning',
    contextLength: 0,
    deprecated: false,
  },
  {
    id: 'chatterbox-tts',
    name: 'Chatterbox TTS Q8_0',
    provider: 'airi-audio-server',
    description: 'High-fidelity expressive speech',
    contextLength: 0,
    deprecated: false,
  },
  {
    id: 'moss-tts',
    name: 'MOSS TTS Local v1.5 Q8_0',
    provider: 'airi-audio-server',
    description: 'Multilingual neural speech',
    contextLength: 0,
    deprecated: false,
  },
]

export interface AiriAudioServerConfig {
  apiKey?: string
  baseUrl?: string
  speed?: number
}

const airiAudioServerFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
  speed: {
    control: 'range',
    labelKey: `${speechFieldKey('speed')}.label`,
    descriptionKey: `${speechFieldKey('speed')}.description`,
    min: 0.5,
    max: 2,
    step: 0.05,
    default: 1,
  },
} satisfies ProviderFormFields<AiriAudioServerConfig>

function expressionTagOf(value: unknown): { category: string, tag: string, description?: string } | null {
  if (typeof value === 'string') {
    return value ? { category: 'other', tag: value } : null
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }

  const tag = (value as { tag?: unknown }).tag
  if (typeof tag !== 'string' || !tag) {
    return null
  }

  const category = (value as { category?: unknown }).category
  const description = (value as { description?: unknown }).description
  return {
    category: typeof category === 'string' && category ? category : 'other',
    tag,
    ...(typeof description === 'string' ? { description } : {}),
  }
}

async function readSpeechCapabilities(config: AiriAudioServerConfig): Promise<SpeechCapabilitiesInfo | null> {
  const apiBaseUrl = toV1SpeechBaseUrl(config.baseUrl)
  if (!apiBaseUrl) {
    return null
  }

  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  const rootBaseUrl = toProviderRootBaseUrl(config.baseUrl)
  const endpoints = [
    `${apiBaseUrl}capabilities`,
    `${rootBaseUrl}capabilities`,
    `${rootBaseUrl}chatterbox/capabilities`,
  ]

  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, { headers })
      if (!response.ok) {
        continue
      }

      const data = await response.json()
      const record = typeof data === 'object' && data !== null
        ? data as Record<string, unknown>
        : {}
      const speech = typeof record.speech === 'object' && record.speech !== null
        ? record.speech as Record<string, unknown>
        : {}
      const rawTags = Array.isArray(speech.expressionTags)
        ? speech.expressionTags
        : Array.isArray(record.expressionTags)
          ? record.expressionTags
          : Array.isArray(record.tags) ? record.tags : []
      const expressionTags = rawTags
        .map(expressionTagOf)
        .filter((tag): tag is NonNullable<typeof tag> => tag !== null)
      const mannerisms = Array.isArray(speech.mannerisms)
        ? speech.mannerisms.filter((mannerism): mannerism is { id: string, label: string, description?: string } =>
            typeof mannerism === 'object' && mannerism !== null
            && typeof (mannerism as { id?: unknown }).id === 'string'
            && typeof (mannerism as { label?: unknown }).label === 'string')
        : []

      return {
        supportsExpressionTags: typeof speech.supportsExpressionTags === 'boolean'
          ? speech.supportsExpressionTags || expressionTags.length > 0
          : expressionTags.length > 0,
        ...(typeof speech.supportsPresets === 'boolean' ? { supportsPresets: speech.supportsPresets } : {}),
        ...(typeof speech.supportsMannerisms === 'boolean' ? { supportsMannerisms: speech.supportsMannerisms } : {}),
        ...(expressionTags.length > 0 ? { expressionTags } : {}),
        ...(mannerisms.length > 0 ? { mannerisms } : {}),
        ...(typeof speech.supportsSSML === 'boolean' ? { supportsSSML: speech.supportsSSML } : {}),
        ...(typeof speech.supportsPitch === 'boolean' ? { supportsPitch: speech.supportsPitch } : {}),
      }
    }
    catch {
      // A capability probe is optional: try the next server endpoint shape.
    }
  }

  return null
}

// The server is the user's own box: no key is required, and the base URL is the only
// thing a user ever edits.
export const providerAiriAudioServer = defineProvider<AiriAudioServerConfig>({
  id: 'airi-audio-server',
  name: 'AIRI Audio Server',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.airi-audio-server.title'),
  description: 'High-Performance Neural Audio Server - Local C++ inference with zero-shot voice cloning and paralinguistic expression tags',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.airi-audio-server.description'),
  tasks: ['text-to-speech'],
  icon: 'i-solar:server-square-bold-duotone',
  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
  }),

  fields: airiAudioServerFields,

  // The server normalises text itself, so the app sends the text as written.
  provides: [PROVIDER_SERVICES.ownTextPreprocessing],

  // The server answers a streaming synthesis request at this path under its base URL.
  speechStreamPath: 'audio/speech',

  /** The server keeps the cloned voices; the app uploads the reference clip to it. */
  voiceClone: { viaServer: true },

  // Synthesis keeps the prefix the user configured — the server's OpenAI-shaped route is
  // `/audio/speech`, appended by xsai — while the discovery probes need the explicit `/v1/` root.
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

        const data = await response.json() as { voices?: AudioServerVoice[] }
        const voices = Array.isArray(data?.voices)
          ? data.voices
          : []
        return voices.map(voice => ({
          id: voice.voice_id || voice.id || voice.name || '',
          name: voice.name || voice.voice_id || voice.id || '',
          provider: 'airi-audio-server',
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
      if (!apiBaseUrl)
        return bundledModels

      try {
        const response = await fetch(`${apiBaseUrl}models`, {
          headers: apiKey
            ? { Authorization: `Bearer ${apiKey}` }
            : {},
        })
        if (!response.ok)
          throw new Error(`HTTP ${response.status}`)

        const data = await response.json() as { data?: AudioServerModel[] }
        const models = Array.isArray(data?.data)
          ? data.data
          : []
        if (models.length > 0) {
          return models.map(model => ({
            id: model.id,
            name: model.name || model.display_name || model.id,
            provider: 'airi-audio-server',
            description: model.description || 'AIRI Audio Server speech generation',
            contextLength: model.context_length || 0,
            deprecated: false,
          }) satisfies ModelInfo)
        }
      }
      catch {
        // The engine may still be starting; the bundled catalog is returned instead.
      }

      return bundledModels
    },
    getSpeechCapabilities: async config => readSpeechCapabilities(config),
  },

  // Always validated: a local server has no credential whose absence could make the
  // probe moot, and the probe is the only way to tell the user it is not running.
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'airi-audio-server:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config) => {
          const resolved = config as AiriAudioServerConfig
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

          // The server predates the `/v1/` prefix on some builds: any one of these answers
          // means it is reachable.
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

          const reason = `Connectivity check failed: ${lastError?.message || 'Server unreachable'}`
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
