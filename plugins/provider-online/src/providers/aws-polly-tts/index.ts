import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { AwsClient } from 'aws4fetch'

import { providerSecretField, providerTextField } from '../../fields'
import { defineProvider } from '../registry'

const defaultRegion = 'us-east-1'
const defaultEngine = 'neural'
const defaultVoice = 'Ivy'

/**
 * Polly's body is `{ Engine, OutputFormat, Text, VoiceId }` and every call carries an
 * AWS SigV4 signature. `createProvider` rewrites the OpenAI speech body into that and
 * signs it.
 */
export interface PollyConfig {
  apiKey?: string
  secretAccessKey?: string
  region?: string
  model?: string
  voice?: string
}

const pollyFields = {
  apiKey: providerSecretField('aws-polly-tts', 'access-key-id'),
  secretAccessKey: providerSecretField('aws-polly-tts', 'secret-access-key'),
  region: providerTextField('aws-polly-tts', 'region', { default: defaultRegion }),
  model: providerTextField('aws-polly-tts', 'model', { default: defaultEngine, section: 'advanced' }),
  voice: providerTextField('aws-polly-tts', 'voice', { default: defaultVoice, section: 'advanced' }),
} satisfies ProviderFormFields<PollyConfig>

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
    accessKeyId: typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : '',
    secretAccessKey: typeof config.secretAccessKey === 'string'
      ? config.secretAccessKey.trim()
      : '',
    region: typeof config.region === 'string' && config.region.trim()
      ? config.region.trim()
      : defaultRegion,
    engine: typeof config.model === 'string' && config.model.trim()
      ? config.model.trim()
      : defaultEngine,
  }
}

// Voices offered before the signed `ListVoices` round-trip runs (or when it fails),
// so the voice picker is never empty for a configured account.
const fallbackVoices: VoiceInfo[] = [
  {
    id: 'Ivy',
    name: 'Ivy',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'female',
    compatibleModels: ['neural', 'standard'],
  },
  {
    id: 'Joanna',
    name: 'Joanna',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'female',
    compatibleModels: ['neural', 'standard'],
  },
  {
    id: 'Kendra',
    name: 'Kendra',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'female',
    compatibleModels: ['neural', 'standard'],
  },
  {
    id: 'Kimberly',
    name: 'Kimberly',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'female',
    compatibleModels: ['neural', 'standard'],
  },
  {
    id: 'Matthew',
    name: 'Matthew',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'male',
    compatibleModels: ['neural', 'standard'],
  },
  {
    id: 'Joey',
    name: 'Joey',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'male',
    compatibleModels: ['neural', 'standard'],
  },
  {
    id: 'Justin',
    name: 'Justin',
    provider: 'aws-polly-tts',
    languages: [
      { code: 'en-US', title: 'English (US)' },
    ],
    gender: 'male',
    compatibleModels: ['neural', 'standard'],
  },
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

  fields: pollyFields,

  /** The voices the vendor ships, offered before its signed `ListVoices` call runs. */
  taskVoices: {
    speech: [
      {
        id: 'Lisa',
        name: 'Lisa',
        gender: 'Female',
        accent: 'nl-BE',
        description: 'A soft, medium-pitched adult female voice with a warm, professional Flemish accent and smooth, gentle cadence.',
      },
      {
        id: 'Laura',
        name: 'Laura',
        gender: 'Female',
        accent: 'nl-NL',
        description: 'A warm, mature, medium-to-low pitched adult female voice with a clear Dutch accent and calm, professional presence.',
      },
      {
        id: 'Olivia',
        name: 'Olivia',
        gender: 'Female',
        accent: 'en-AU',
        description: 'A youthful, cheerful female voice with a bright Australian accent, clear timbre, and energetic, friendly cadence.',
      },
      {
        id: 'Amy',
        name: 'Amy',
        gender: 'Female',
        accent: 'en-GB',
        description: 'A warm, clear, and professional adult female voice with a smooth British accent and a sincere, confident cadence.',
      },
      {
        id: 'Brian',
        name: 'Brian',
        gender: 'Male',
        accent: 'en-GB',
        description: 'A deep, resonant, and calm baritone male voice with a polished British accent, sounding mature and authoritative yet reassuring.',
      },
      {
        id: 'Kajal',
        name: 'Kajal',
        gender: 'Female',
        accent: 'en-IN',
        description: 'A gentle, medium-pitched adult female voice with a smooth Indian English accent, clear timbre, and a professional, sincere delivery.',
      },
      {
        id: 'Niamh',
        name: 'Niamh',
        gender: 'Female',
        accent: 'en-IE',
        description: 'A warm, slightly breathy adult female voice with a soft Irish accent, friendly cadence, and gentle, comforting tone.',
      },
      {
        id: 'Aria',
        name: 'Aria',
        gender: 'Female',
        accent: 'en-NZ',
        description: 'A bright, youthful adult female voice with a clear New Zealand accent, smooth timbre, and approachable, professional cadence.',
      },
      {
        id: 'Jasmine',
        name: 'Jasmine',
        gender: 'Female',
        accent: 'en-SG',
        description: 'A calm, professional, and clear adult female voice with a subtle Singaporean accent, medium pitch, and a confident, steady delivery.',
      },
      {
        id: 'Ayanda',
        name: 'Ayanda',
        gender: 'Female',
        accent: 'en-ZA',
        description: 'A rich, deep, and smooth mature female voice with a professional South African accent, confident presence, and warm cadence.',
      },
      {
        id: 'Danielle',
        name: 'Danielle',
        gender: 'Female',
        accent: 'en-US',
        description: 'A clear, bright, and professional adult female voice with a standard American accent, friendly cadence, and warm timbre.',
      },
      {
        id: 'Joanna',
        name: 'Joanna',
        gender: 'Female',
        accent: 'en-US',
        description: 'A smooth, confident, and professional adult female voice with a standard American accent and a clear, authoritative presence.',
      },
      {
        id: 'Salli',
        name: 'Salli',
        gender: 'Female',
        accent: 'en-US',
        description: 'A youthful, bright, and cheerful female voice with a light American accent, energetic cadence, and friendly tone.',
      },
      {
        id: 'Matthew',
        name: 'Matthew',
        gender: 'Male',
        accent: 'en-US',
        description: 'A warm, natural, medium-pitched adult male voice with a standard American accent, smooth timbre, and friendly, professional cadence.',
      },
      {
        id: 'Ruth',
        name: 'Ruth',
        gender: 'Female',
        accent: 'en-US',
        description: 'A mature, warm, and comforting female voice with a standard American accent, smooth timbre, and a reassuring, professional presence.',
      },
      {
        id: 'Stephen',
        name: 'Stephen',
        gender: 'Male',
        accent: 'en-US',
        description: 'A clear, confident, and professional adult male voice with a standard American accent, medium pitch, and energetic delivery.',
      },
      {
        id: 'Tiffany',
        name: 'Tiffany',
        gender: 'Female',
        accent: 'en-US',
        description: 'A youthful, bright, and clear female voice with a standard American accent, friendly cadence, and cheerful, approachable tone.',
      },
      {
        id: 'Lea',
        name: 'Lea',
        gender: 'Female',
        accent: 'fr-FR',
        description: 'A smooth, soft, and slightly breathy adult female voice with a clear French accent and a gentle, romantic cadence.',
      },
      {
        id: 'Remi',
        name: 'Remi',
        gender: 'Male',
        accent: 'fr-FR',
        description: 'A warm, medium-pitched adult male voice with a smooth French accent, calm timbre, and professional, polite tone.',
      },
      {
        id: 'Isabelle',
        name: 'Isabelle',
        gender: 'Female',
        accent: 'fr-BE',
        description: 'A soft, gentle, and warm adult female voice with a Belgian French accent, clear timbre, and a sincere, reassuring cadence.',
      },
      {
        id: 'Gabrielle',
        name: 'Gabrielle',
        gender: 'Female',
        accent: 'fr-CA',
        description: 'A clear, confident, and expressive adult female voice with a Canadian French accent, medium pitch, and professional delivery.',
      },
      {
        id: 'Liam',
        name: 'Liam',
        gender: 'Male',
        accent: 'fr-CA',
        description: 'A friendly, energetic, and youthful adult male voice with a Canadian French accent, clear timbre, and warm tone.',
      },
      {
        id: 'Vicki',
        name: 'Vicki',
        gender: 'Female',
        accent: 'de-DE',
        description: 'A clear, precise, and professional adult female voice with a standard German accent, medium pitch, and confident presence.',
      },
      {
        id: 'Hannah',
        name: 'Hannah',
        gender: 'Female',
        accent: 'de-AT',
        description: 'A warm, friendly, and smooth adult female voice with an Austrian German accent, clear timbre, and gentle cadence.',
      },
      {
        id: 'Sabrina',
        name: 'Sabrina',
        gender: 'Female',
        accent: 'de-CH',
        description: 'A calm, professional, and slightly bright adult female voice with a Swiss German accent and a reassuring, clear delivery.',
      },
      {
        id: 'Bianca',
        name: 'Bianca',
        gender: 'Female',
        accent: 'it-IT',
        description: 'A clear, medium-pitched adult female voice with a distinct Italian accent, smooth and warm timbre, and a professional, confident cadence.',
      },
      {
        id: 'Seoyeon',
        name: 'Seoyeon',
        gender: 'Female',
        accent: 'ko-KR',
        description: 'A youthful, light, and bright adult female voice with a clear Korean accent, clear timbre, and a cheerful, friendly delivery.',
      },
      {
        id: 'Ola',
        name: 'Ola',
        gender: 'Female',
        accent: 'pl-PL',
        description: 'A smooth, medium-pitched adult female voice with a clear Polish accent, warm and friendly timbre, and professional cadence.',
      },
      {
        id: 'Camila',
        name: 'Camila',
        gender: 'Female',
        accent: 'pt-BR',
        description: 'A warm, expressive adult female voice with a smooth Brazilian Portuguese accent, clear timbre, and a confident, natural delivery.',
      },
      {
        id: 'Lucia',
        name: 'Lucia',
        gender: 'Female',
        accent: 'es-ES',
        description: 'A clear, energetic, and professional adult female voice with a standard Spanish accent, medium pitch, and confident cadence.',
      },
      {
        id: 'Sergio',
        name: 'Sergio',
        gender: 'Male',
        accent: 'es-ES',
        description: 'A warm, friendly, medium-pitched adult male voice with a standard Spanish accent, smooth timbre, and approachable delivery.',
      },
      {
        id: 'Mia',
        name: 'Mia',
        gender: 'Female',
        accent: 'es-MX',
        description: 'A youthful, soft, and warm female voice with a clear Mexican Spanish accent, gentle timbre, and a sincere cadence.',
      },
      {
        id: 'Andres',
        name: 'Andres',
        gender: 'Male',
        accent: 'es-MX',
        description: 'A clear, professional, and confident adult male voice with a standard Mexican Spanish accent, medium pitch, and steady cadence.',
      },
      {
        id: 'Lupe',
        name: 'Lupe',
        gender: 'Female',
        accent: 'es-US',
        description: 'A mature, warm, and professional adult female voice with a standard US Spanish accent, smooth timbre, and reassuring presence.',
      },
      {
        id: 'Pedro',
        name: 'Pedro',
        gender: 'Male',
        accent: 'es-US',
        description: 'A friendly, energetic, and medium-pitched adult male voice with a US Spanish accent, clear timbre, and dynamic delivery.',
      },
    ],
  },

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
      {
        id: 'neural',
        name: 'Neural',
        provider: 'aws-polly-tts',
        description: 'Lifelike and general purpose',
      },
      {
        id: 'generative',
        name: 'Generative',
        provider: 'aws-polly-tts',
        description: 'Ultra-high quality',
      },
      {
        id: 'long-form',
        name: 'Long-form',
        provider: 'aws-polly-tts',
        description: 'Narrations',
      },
      {
        id: 'standard',
        name: 'Standard',
        provider: 'aws-polly-tts',
        description: 'Legacy AWS voices',
      },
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
          languages: (Array.isArray(voice.LanguageCode)
            ? voice.LanguageCode
            : [voice.LanguageCode]).map(code => ({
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
    validateConfig: [
      ({ t }) => ({
        id: 'aws-polly-tts:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const errors: Array<{ error: unknown }> = []
          if (!resolveCredentials(config as PollyConfig).accessKeyId) {
            errors.push({
              error: new Error('AWS Access Key ID is required.'),
            })
          }
          if (!resolveCredentials(config as PollyConfig).secretAccessKey) {
            errors.push({
              error: new Error('AWS Secret Access Key is required.'),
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
      supportsSSML: true,
      supportsPitch: false,
    },
  },
})
