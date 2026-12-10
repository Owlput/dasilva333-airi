import type { TranscriptionProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://api.xiaomimimo.com/v1/'
const defaultModel = 'mimo-v2-omni'

// MiMo has no `/audio/transcriptions` route: audio is transcribed by asking the omni
// model's chat completion to read a base64 `input_audio` part, so the provider keeps
// the OpenAI transcription surface and rewrites the multipart upload into that body.
const mimoConfigSchema = z.object({
  apiKey: z
    .string('API Key'),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
  model: z
    .string('Model')
    .optional()
    .default(defaultModel),
})

type MimoAudioTranscriptionConfig = z.input<typeof mimoConfigSchema>

export const providerMimoAudioTranscription = defineProvider<MimoAudioTranscriptionConfig>({
  id: 'mimo-audio-transcription',
  name: 'Xiaomi MiMo',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.mimo.title'),
  description: 'api.xiaomimimo.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.mimo.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'],
  icon: 'i-simple-icons:xiaomi',

  createProviderConfig: ({ t }) => mimoConfigSchema.extend({
    apiKey: mimoConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: mimoConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    const rawBaseUrl = typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : defaultBaseUrl
    const baseUrl = rawBaseUrl.endsWith('/') ? rawBaseUrl : `${rawBaseUrl}/`
    const resolvedModel = typeof config.model === 'string' && config.model.trim() ? config.model.trim() : defaultModel

    return {
      transcription: (model: string) => ({
        baseURL: baseUrl,
        model: model || resolvedModel,
        headers: {},
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (!(init?.body instanceof FormData))
            throw new Error('No audio file provided for transcription.')

          const file = init.body.get('file')
          if (!(file instanceof Blob))
            throw new Error('No audio file provided for transcription.')

          const modelName = String(init.body.get('model') || model || resolvedModel)
          const arrayBuffer = await file.arrayBuffer()
          const bytes = new Uint8Array(arrayBuffer)
          let binary = ''
          for (let i = 0; i < bytes.length; i++)
            binary += String.fromCharCode(bytes[i])
          const base64Data = btoa(binary)

          let format = 'wav'
          if (file.type) {
            const subtype = file.type.split('/')[1] || ''
            if (subtype === 'webm' || subtype === 'mp4')
              format = subtype
            else if (subtype === 'mpeg' || subtype === 'mp3')
              format = 'mp3'
          }

          const response = await fetch(new URL('chat/completions', baseUrl), {
            method: 'POST',
            // MiMo authenticates with the `api-key` header rather than a bearer token.
            headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
            body: JSON.stringify({
              model: modelName,
              messages: [{
                role: 'user',
                content: [
                  { type: 'text', text: 'Transcribe the audio content.' },
                  { type: 'input_audio', input_audio: { data: base64Data, format } },
                ],
              }],
            }),
          })
          if (!response.ok) {
            const errorBody = await response.text().catch(() => '')
            throw new Error(`MiMo transcription failed: ${response.status} ${response.statusText}${errorBody ? ` — ${errorBody}` : ''}`)
          }

          const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
          return new Response(JSON.stringify({ text: data.choices?.[0]?.message?.content || '' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        },
      }),
    } as unknown as TranscriptionProviderWithExtraOptions<string, any>
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'mimo-v2-omni', name: 'MiMo V2 Omni', provider: 'mimo-audio-transcription', description: 'Omni-modal model with native audio understanding and speech-to-text', contextLength: 256000, deprecated: false },
      { id: 'mimo-v2.5', name: 'MiMo V2.5', provider: 'mimo-audio-transcription', description: 'Latest omni-modal model with audio understanding, 1M context', contextLength: 1_000_000, deprecated: false },
    ],
    listVoices: async (): Promise<VoiceInfo[]> => [],
  },

  validationRequiredWhen(config) {
    return !!config.apiKey?.trim()
  },
  validators: {
    ...createOpenAICompatibleValidators({
      checks: [],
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
