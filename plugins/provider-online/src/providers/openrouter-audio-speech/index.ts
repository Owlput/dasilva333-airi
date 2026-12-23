import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { decodeBase64Bytes, pcm16ToWav } from '../../audio/wav'
import { apiKeyField, baseUrlField } from '../../fields'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://openrouter.ai/api/v1/'
const defaultModel = 'openai/gpt-audio-mini'
const defaultVoice = 'alloy'

// OpenRouter has no `/audio/speech` route: TTS is a chat completion that returns audio
// parts as base64 PCM16 in SSE deltas. The provider keeps the OpenAI speech surface and
// adds the WAV header the browser needs before it plays raw PCM.
const speechSampleRate = 24_000

export interface OpenRouterSpeechConfig {
  apiKey?: string
  baseUrl?: string
}

const openRouterFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<OpenRouterSpeechConfig>

function resolveBaseUrl(config: OpenRouterSpeechConfig): string {
  const raw = typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
  return raw.endsWith('/')
    ? raw
    : `${raw}/`
}

async function readAudioChunks(response: Response): Promise<string[]> {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done)
      break

    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()!

    for (const line of lines) {
      if (!line.startsWith('data: '))
        continue
      const data = line.slice('data: '.length).trim()
      if (data === '[DONE]')
        continue

      try {
        const chunk = JSON.parse(data) as { choices?: Array<{ delta?: { audio?: { data?: string } } }> }
        const audio = chunk.choices?.[0]?.delta?.audio
        if (audio?.data)
          chunks.push(audio.data)
      }
      catch (error) {
        console.warn('Skipping malformed SSE chunk from OpenRouter audio stream:', data, error)
      }
    }
  }

  return chunks
}

export const providerOpenRouterAudioSpeech = defineProvider<OpenRouterSpeechConfig>({
  id: 'openrouter-audio-speech',
  name: 'OpenRouter',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.openrouter-audio-speech.title'),
  description: 'Unified Speech Gateway - Access partner TTS models through OpenRouter',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.openrouter-audio-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:openrouter',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: openRouterFields,

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    const baseUrl = resolveBaseUrl(config)

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: model => ({
        baseURL: baseUrl,
        model: model || defaultModel,
        async fetch(_input: RequestInfo | URL, init?: RequestInit) {
          if (!init?.body || typeof init.body !== 'string')
            throw new Error('Invalid request body')

          const body = JSON.parse(init.body) as { input?: string, voice?: string }
          const response = await globalThis.fetch(new URL('chat/completions', baseUrl), {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: model || defaultModel,
              messages: [
                { role: 'user', content: `Read this text aloud exactly as written, without any commentary or extra words:\n\n${body.input}` },
              ],
              modalities: ['text', 'audio'],
              audio: { voice: body.voice || defaultVoice, format: 'pcm16' },
              stream: true,
            }),
          })

          if (!response.ok) {
            const errorText = await response.text()
            throw new Error(`OpenRouter audio request failed: ${response.status} ${errorText}`)
          }

          const pcmBytes = decodeBase64Bytes((await readAudioChunks(response)).join(''))

          return new Response(pcm16ToWav(pcmBytes, speechSampleRate), {
            status: 200,
            headers: { 'Content-Type': 'audio/wav' },
          })
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (config): Promise<ModelInfo[]> => {
      const response = await fetch(`${resolveBaseUrl(config)}models?output_modality=audio`)
      if (!response.ok)
        return []

      const json = await response.json() as { data?: Array<{ id: string, name?: string, description?: string, context_length?: number }> }
      return (json.data ?? []).map(model => ({
        id: model.id,
        name: model.name || model.id,
        provider: 'openrouter-audio-speech',
        description: model.description || '',
        contextLength: model.context_length || 0,
      }))
    },
    // OpenRouter audio models accept the standard OpenAI voice names; there is no
    // listing endpoint for them.
    listVoices: async (): Promise<VoiceInfo[]> => [
      'alloy',
      'ash',
      'ballad',
      'coral',
      'echo',
      'fable',
      'onyx',
      'nova',
      'sage',
      'shimmer',
      'verse',
    ].map(id => ({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      provider: 'openrouter-audio-speech',
      languages: [],
    })),
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'openrouter-audio-speech:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const resolved = config as OpenRouterSpeechConfig
          const errors: Array<{ error: unknown }> = []

          if (typeof resolved.apiKey !== 'string' || !resolved.apiKey.trim()) {
            errors.push({
              error: new Error('API Key is required.'),
            })
          }

          try {
            const parsed = new URL(resolveBaseUrl(resolved))
            if (!parsed.host) {
              errors.push({
                error: new Error('Base URL is not absolute. Check your input.'),
              })
            }
          }
          catch {
            errors.push({
              error: new Error('Base URL is invalid. It must be an absolute URL.'),
            })
          }

          return {
            errors,
            reason: errors.length > 0
              ? errors.map(item => (item.error as Error).message).join(', ')
              : '',
            reasonKey: '',
            valid: errors.length === 0,
          }
        },
      }),
    ],
  },
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
