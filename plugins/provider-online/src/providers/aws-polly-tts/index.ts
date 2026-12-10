import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { AwsClient } from 'aws4fetch'
import { z } from 'zod'

import { defineProvider } from '../registry'

const defaultRegion = 'us-east-1'
const defaultEngine = 'neural'
const defaultVoice = 'Ivy'

// Polly is not an OpenAI-shaped service: the request body is `{ Engine, OutputFormat,
// Text, VoiceId }` and every call has to carry an AWS SigV4 signature. `createProvider`
// therefore hands back a provider whose `fetch` rewrites the OpenAI speech body into
// Polly's and signs the result.
const pollyConfigSchema = z.object({
  apiKey: z
    .string('Access Key ID')
    .optional(),
  secretAccessKey: z
    .string('Secret Access Key')
    .optional(),
  region: z
    .string('Region')
    .optional()
    .default(defaultRegion),
  model: z
    .string('Engine')
    .optional()
    .default(defaultEngine),
  voice: z
    .string('Voice')
    .optional()
    .default(defaultVoice),
})

type PollyConfig = z.input<typeof pollyConfigSchema>

interface PollyVoice {
  Id: string
  Name: string
  Gender?: string
  LanguageCode: string | string[]
  LanguageName?: string
  SupportedEngines?: string[]
}

function resolveCredentials(config: PollyConfig) {
  return {
    accessKeyId: typeof config.apiKey === 'string' ? config.apiKey.trim() : '',
    secretAccessKey: typeof config.secretAccessKey === 'string' ? config.secretAccessKey.trim() : '',
    region: typeof config.region === 'string' && config.region.trim() ? config.region.trim() : defaultRegion,
    engine: typeof config.model === 'string' && config.model.trim() ? config.model.trim() : defaultEngine,
  }
}

// Voices offered before the signed `ListVoices` round-trip runs (or when it fails),
// so the voice picker is never empty for a configured account.
const fallbackVoices: VoiceInfo[] = [
  { id: 'Ivy', name: 'Ivy', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'female', compatibleModels: ['neural', 'standard'] },
  { id: 'Joanna', name: 'Joanna', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'female', compatibleModels: ['neural', 'standard'] },
  { id: 'Kendra', name: 'Kendra', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'female', compatibleModels: ['neural', 'standard'] },
  { id: 'Kimberly', name: 'Kimberly', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'female', compatibleModels: ['neural', 'standard'] },
  { id: 'Matthew', name: 'Matthew', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'male', compatibleModels: ['neural', 'standard'] },
  { id: 'Joey', name: 'Joey', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'male', compatibleModels: ['neural', 'standard'] },
  { id: 'Justin', name: 'Justin', provider: 'aws-polly-tts', languages: [{ code: 'en-US', title: 'English (US)' }], gender: 'male', compatibleModels: ['neural', 'standard'] },
]

export const providerAwsPollyTts = defineProvider<PollyConfig>({
  id: 'aws-polly-tts',
  name: 'Amazon AWS Polly',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.aws-polly-tts.title'),
  description: 'AWS Ecosystem - Native High-Quality Neural Voices from Amazon Polly',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.aws-polly-tts.description'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-logos:aws',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => pollyConfigSchema.extend({
    apiKey: pollyConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    secretAccessKey: pollyConfigSchema.shape.secretAccessKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    region: pollyConfigSchema.shape.region.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    const { accessKeyId, secretAccessKey, region } = resolveCredentials(config)

    if (!accessKeyId || !secretAccessKey)
      throw new Error('AWS credentials (Access Key ID and Secret Access Key) are required.')

    const client = new AwsClient({
      accessKeyId,
      secretAccessKey,
      region,
      service: 'polly',
    })

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: model => ({
        baseURL: `https://polly.${region}.amazonaws.com/v1/`,
        model,
        headers: {},
        async fetch(_url: string | URL | Request, options?: RequestInit) {
          const pollyUrl = `https://polly.${region}.amazonaws.com/v1/speech`
          const rawBody = options?.body

          let pollyBody: string
          try {
            const body = JSON.parse(String(rawBody)) as { input?: string, model?: string, voice?: string }
            pollyBody = JSON.stringify({
              Engine: body.model || defaultEngine,
              OutputFormat: 'mp3',
              Text: body.input,
              VoiceId: body.voice || defaultVoice,
            })
          }
          catch (error) {
            // A non-JSON body is passed through untouched so the caller sees Polly's
            // own parse error instead of a silent empty request.
            console.warn('Failed to parse speech body for transformation:', error)
            pollyBody = String(rawBody)
          }

          const signed = await client.sign(pollyUrl, {
            ...options,
            method: 'POST',
            body: pollyBody,
          })

          return fetch(signed)
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'neural', name: 'Neural', provider: 'aws-polly-tts', description: 'Lifelike and general purpose' },
      { id: 'generative', name: 'Generative', provider: 'aws-polly-tts', description: 'Ultra-high quality' },
      { id: 'long-form', name: 'Long-form', provider: 'aws-polly-tts', description: 'Narrations' },
      { id: 'standard', name: 'Standard', provider: 'aws-polly-tts', description: 'Legacy AWS voices' },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const { accessKeyId, secretAccessKey, region, engine } = resolveCredentials(config)
      const voicesForEngine = fallbackVoices.filter(voice => voice.compatibleModels?.includes(engine))

      if (!accessKeyId || !secretAccessKey)
        return voicesForEngine

      try {
        const client = new AwsClient({
          accessKeyId,
          secretAccessKey,
          region,
          service: 'polly',
        })

        const url = `https://polly.${region}.amazonaws.com/v1/voices?Engine=${engine}`
        const signed = await client.sign(url, { method: 'GET' })
        const response = await fetch(signed)

        if (!response.ok) {
          console.warn('AWS Polly ListVoices failed:', await response.json().catch(() => response.statusText))
          return voicesForEngine
        }

        const data = await response.json() as { Voices?: PollyVoice[] }
        const voices = data.Voices ?? []

        if (voices.length === 0)
          return voicesForEngine

        return voices.map(voice => ({
          id: voice.Id,
          name: voice.Name,
          provider: 'aws-polly-tts',
          languages: (Array.isArray(voice.LanguageCode) ? voice.LanguageCode : [voice.LanguageCode]).map(code => ({
            code,
            title: voice.LanguageName || code,
          })),
          gender: voice.Gender?.toLowerCase(),
          compatibleModels: voice.SupportedEngines ?? [],
        }))
      }
      catch (error) {
        console.warn('Error fetching AWS Polly voices:', error)
        return voicesForEngine
      }
    },
  },

  // Both halves of the credential pair are needed to sign anything, and there is no
  // unauthenticated endpoint to probe, so the config check is the whole contract.
  validators: {
    validateConfig: [({ t }) => ({
      id: 'aws-polly-tts:check-config',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
      validator: (config) => {
        const errors: Array<{ error: unknown }> = []
        if (!resolveCredentials(config as PollyConfig).accessKeyId)
          errors.push({ error: new Error('AWS Access Key ID is required.') })
        if (!resolveCredentials(config as PollyConfig).secretAccessKey)
          errors.push({ error: new Error('AWS Secret Access Key is required.') })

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
      supportsSSML: true,
      supportsPitch: false,
    },
  },
})
