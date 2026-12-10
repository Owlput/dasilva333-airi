import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { z } from 'zod'

import { decodeBase64Bytes, pcm16ToWav } from '../../audio/wav'
import { getProviderOnlineRuntime } from '../../runtime'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://generativelanguage.googleapis.com/v1beta/'
const defaultModel = 'gemini-2.5-flash-preview-tts'
const defaultVoice = 'Kore'
const speechSampleRate = 24_000

/**
 * The chat provider whose key this one may share, because Google AI Studio issues a
 * single key for both APIs.
 */
const sharedCredentialProviderId = 'google-generative-ai'

// Gemini's TTS is a `generateContent` call with `responseModalities: ['AUDIO']` that
// answers with base64 PCM16 inside `inlineData`. The provider keeps the OpenAI speech
// surface and adapts the request and the answer.
const geminiConfigSchema = z.object({
  apiKey: z
    .string('API Key')
    .optional(),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
})

type GeminiSpeechConfig = z.input<typeof geminiConfigSchema>

function resolveBaseUrl(config: GeminiSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : defaultBaseUrl
  return raw.endsWith('/') ? raw : `${raw}/`
}

/**
 * The key this provider runs on: its own when the user pasted one, otherwise the one the
 * app already holds for the chat provider.
 *
 * The app owns credential storage, so the fallback arrives through
 * `sharedCredential` rather than a storage read here — an earlier version read
 * `window.localStorage['settings/credentials/providers']` directly, which pinned this
 * vendor to one host's key layout.
 */
async function resolveApiKey(config: GeminiSpeechConfig): Promise<string> {
  const dedicated = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  if (dedicated)
    return dedicated

  const shared = await getProviderOnlineRuntime().sharedCredential?.(sharedCredentialProviderId)
  return typeof shared === 'string' ? shared.trim() : ''
}

export const providerGoogleGeminiAudioSpeech = defineProvider<GeminiSpeechConfig>({
  id: 'google-gemini-audio-speech',
  name: 'Google Gemini',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.google-gemini-audio-speech.title'),
  description: 'aistudio.google.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.google-gemini-audio-speech.description'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-lobe-icons:gemini',
  iconColor: 'i-lobe-icons:gemini-color',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => geminiConfigSchema.extend({
    apiKey: geminiConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: geminiConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  async createProvider(config) {
    const apiKey = await resolveApiKey(config)
    const baseUrl = resolveBaseUrl(config)

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: model => ({
        baseURL: baseUrl,
        model: model || defaultModel,
        async fetch(_input: RequestInfo | URL, init?: RequestInit) {
          if (!init?.body || typeof init.body !== 'string')
            throw new Error('Invalid request body')

          const body = JSON.parse(init.body) as { input?: string, model?: string, voice?: string, temperature?: number }
          if (!body.input)
            throw new Error('Missing input text for Gemini TTS')

          const targetModel = body.model || model || defaultModel
          const response = await fetch(new URL(`models/${targetModel}:generateContent`, baseUrl), {
            method: 'POST',
            headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: body.input }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: body.voice || defaultVoice } },
                },
                ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
              },
            }),
          })

          if (!response.ok) {
            const errorText = await response.text().catch(() => '')
            throw new Error(`Gemini TTS request failed: ${response.status} ${errorText}`)
          }

          const data = await response.json() as {
            candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>
          }
          const audioBase64 = data.candidates?.[0]?.content?.parts?.find(part => part.inlineData)?.inlineData?.data
          if (!audioBase64)
            throw new Error('Gemini TTS response missing audio data')

          return new Response(pcm16ToWav(decodeBase64Bytes(audioBase64), speechSampleRate), {
            status: 200,
            headers: { 'Content-Type': 'audio/wav' },
          })
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'gemini-2.5-flash-preview-tts', name: 'Gemini 2.5 Flash Preview TTS', provider: 'google-gemini-audio-speech', description: 'Fast multimodal TTS model' },
      { id: 'gemini-2.5-pro-preview-tts', name: 'Gemini 2.5 Pro Preview TTS', provider: 'google-gemini-audio-speech', description: 'High-quality multimodal TTS model' },
      { id: 'gemini-3.1-flash-tts-preview', name: 'Gemini 3.1 Flash TTS Preview', provider: 'google-gemini-audio-speech', description: 'Next-gen flash TTS preview' },
    ],
    listVoices: async (): Promise<VoiceInfo[]> => [
      ['Zephyr', 'Bright'],
      ['Puck', 'Upbeat'],
      ['Charon', 'Informative'],
      ['Kore', 'Firm'],
      ['Fenrir', 'Excitable'],
      ['Leda', 'Youthful'],
      ['Orus', 'Firm'],
      ['Aoede', 'Breezy'],
      ['Callirrhoe', 'Easy-going'],
      ['Autonoe', 'Bright'],
      ['Enceladus', 'Breathy'],
      ['Iapetus', 'Clear'],
      ['Umbriel', 'Easy-going'],
      ['Algieba', 'Smooth'],
      ['Despina', 'Smooth'],
      ['Erinome', 'Clear'],
      ['Algenib', 'Gravelly'],
      ['Rasalgethi', 'Informative'],
      ['Laomedeia', 'Upbeat'],
      ['Achernar', 'Soft'],
      ['Alnilam', 'Firm'],
      ['Schedar', 'Even'],
      ['Gacrux', 'Mature'],
      ['Pulcherrima', 'Forward'],
      ['Achird', 'Friendly'],
      ['Zubenelgenubi', 'Casual'],
      ['Vindemiatrix', 'Gentle'],
      ['Sadachbia', 'Lively'],
      ['Sadaltager', 'Knowledgeable'],
      ['Sulafat', 'Warm'],
    ].map(([id, description]) => ({
      id,
      name: id,
      provider: 'google-gemini-audio-speech',
      description,
      languages: [{ code: 'auto', title: 'Auto' }],
    })),
  },

  // No probe: the key is checked by the config validator, and a request is only made when
  // the user actually synthesises.
  validators: {
    validateConfig: [({ t }) => ({
      id: 'google-gemini-audio-speech:check-config',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
      validator: async (config) => {
        const apiKey = await resolveApiKey(config as GeminiSpeechConfig)
        const errors: Array<{ error: unknown }> = []
        if (!apiKey)
          errors.push({ error: new Error('API Key is required (or configure Google Gemini chat provider).') })

        return {
          errors,
          reason: errors.length > 0 ? errors.map(item => (item.error as Error).message).join(', ') : '',
          reasonKey: '',
          valid: errors.length === 0,
        }
      },
    })],
  },
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
