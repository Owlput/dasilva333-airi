import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createOpenAI } from '@xsai-ext/providers/create'
import { listModels } from '@xsai/model'

import { apiKeyField, baseUrlField, providerTextField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

interface CompatibleVoice {
  id?: string
  name?: string
  voice_id?: string
  preview_url?: string
  preview_audio_url?: string
  languages?: { code: string, title: string }[]
  gender?: string
  labels?: { gender?: string }
}

interface RemoteModel {
  id: string
  name?: string
  display_name?: string
  description?: string
  context_length?: number
}

export interface OpenAICompatibleAudioSpeechConfig {
  apiKey?: string
  /** No default endpoint: this vendor exists so a user can point AIRI at their own gateway. */
  baseUrl?: string
  /** Pins the voice listing when probing fails. */
  voicesPath?: string
}

const openAICompatibleAudioSpeechFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(''),
  voicesPath: providerTextField('openai-compatible-audio-speech', 'voices-path', {
    default: '',
    section: 'advanced',
  }),
} satisfies ProviderFormFields<OpenAICompatibleAudioSpeechConfig>

function resolveBaseUrl(config: OpenAICompatibleAudioSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string'
    ? config.baseUrl.trim()
    : ''
  if (!raw || raw.endsWith('/'))
    return raw

  return `${raw}/`
}

function resolveVoicesPath(config: OpenAICompatibleAudioSpeechConfig): string {
  return typeof config.voicesPath === 'string'
    ? config.voicesPath.trim()
    : ''
}

/**
 * Normalise a raw voices payload into `VoiceInfo`s. There is no canonical `/voices`
 * spec (OpenAI ships a static list); third-party servers use incompatible shapes:
 * object arrays (`{ id, name, voice_id }`) and plain string arrays (`['Abigail.wav', …]`).
 */
function normalizeVoices(voices: Array<string | CompatibleVoice>): VoiceInfo[] {
  return voices.map(voice => typeof voice === 'string'
    ? {
        id: voice,
        // Strip common audio file extensions for a cleaner display name.
        name: voice.replace(/\.(wav|mp3|ogg|flac|m4a)$/i, ''),
        provider: 'openai-compatible-audio-speech',
        languages: [],
      }
    : {
        id: voice.id || voice.voice_id || voice.name || '',
        name: voice.name || voice.id || '',
        provider: 'openai-compatible-audio-speech',
        previewURL: voice.preview_url || voice.preview_audio_url,
        languages: voice.languages || [],
        gender: voice.gender || voice.labels?.gender,
      })
}

async function fetchVoices(url: string, apiKey: string): Promise<VoiceInfo[] | null> {
  try {
    const response = await fetch(url, {
      headers: apiKey
        ? { Authorization: `Bearer ${apiKey}` }
        : {},
    })
    if (response.ok) {
      const payload = await response.json() as { voices?: Array<string | CompatibleVoice>, data?: Array<string | CompatibleVoice> } | Array<string | CompatibleVoice>
      const voices = Array.isArray(payload)
        ? payload
        : (payload.voices || payload.data || null)
      if (Array.isArray(voices) && voices.length > 0)
        return normalizeVoices(voices)
    }
  }
  catch {
    // Expected while probing: the next candidate path may still answer.
  }

  return null
}

export const providerOpenAICompatibleAudioSpeech = defineProvider<OpenAICompatibleAudioSpeechConfig>({
  id: 'openai-compatible-audio-speech',
  name: 'OpenAI Compatible',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openai-compatible.title'),
  description: 'Bring Your Own Endpoint - Connect any OpenAI-style TTS API or self-hosted gateway',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openai-compatible-audio-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:openai',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: openAICompatibleAudioSpeechFields,

  // The OpenAI speech surface answers a streaming synthesis request at this path.
  speechStreamPath: 'audio/speech',

  /** The voice ids the OpenAI speech surface defines, offered as a starting point. */
  taskVoices: {
    speech: [
      'alloy',
      'echo',
      'fable',
      'onyx',
      'nova',
      'shimmer',
    ].map(id => ({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      group: 'OpenAI Voices',
    })),
  },

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    return createOpenAI(apiKey, resolveBaseUrl(config))
  },

  extraMethods: {
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const baseUrl = resolveBaseUrl(config)
      const voicesPath = resolveVoicesPath(config)

      if (!baseUrl)
        return []

      // A pinned path skips the probe waterfall entirely.
      if (voicesPath) {
        const pinnedPath = voicesPath.startsWith('/')
          ? voicesPath.slice(1)
          : voicesPath
        return await fetchVoices(`${baseUrl}${pinnedPath}`, apiKey) || []
      }

      // Probe order mirrors the shapes self-hosted servers actually ship: the
      // `/audio/voices` sibling of `/audio/speech`, the unspeech convention, then the
      // root `/voices` of servers that do not use a `/v1/` prefix.
      const rootUrl = baseUrl.replace(/v1\/$/, '')
      const voices = await fetchVoices(`${baseUrl}audio/voices`, apiKey)
        || await fetchVoices(`${baseUrl}voices`, apiKey)
        || await fetchVoices(`${rootUrl}voices`, apiKey)

      return voices || []
    },
    listModels: async (config): Promise<ModelInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const baseUrl = resolveBaseUrl(config)

      if (!apiKey || !baseUrl)
        return []

      // Only TTS-shaped models belong in a speech model picker.
      const models = await listModels({ apiKey, baseURL: baseUrl }) as RemoteModel[]
      return models
        .filter((model) => {
          const modelId = model.id.toLowerCase()
          return modelId.includes('tts') || modelId.includes('speech') || modelId.includes('audio') || modelId.includes('kokoro')
        })
        .map(model => ({
          id: model.id,
          name: model.name || model.display_name || model.id,
          provider: 'openai-compatible-audio-speech',
          description: model.description || '',
          contextLength: model.context_length || 0,
          deprecated: false,
        }) satisfies ModelInfo)
    },
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    ...createOpenAICompatibleValidators({
      checks: [],
    }),
  },
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
    // The endpoint takes whatever voice string its model knows, which is not listable.
    acceptsUnlistedVoiceIds: true,
  },
})
