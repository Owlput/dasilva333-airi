import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { TranscriptionProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'
import type { AliyunRealtimeSpeechExtraOptions } from './stream-transcription'
import type { AliyunNlsRegion } from './transport'

import { providerSecretField, providerTextField } from '../../fields'
import { defineProvider } from '../registry'
import { createAliyunNLSProvider as createAliyunNlsStreamProvider, streamAliyunTranscription } from './stream-transcription'
import { ALIYUN_NLS_REGIONS } from './transport'

const defaultRegion: AliyunNlsRegion = 'cn-shanghai'
const defaultModel = 'aliyun-nls-v1'
const aliyunNlsRegions: ReadonlySet<string> = new Set(ALIYUN_NLS_REGIONS)

/**
 * What Aliyun NLS accepts: audio is pushed over a WebSocket whose handshake starts with a
 * short-lived token minted from the AccessKey pair, not an OpenAI-compatible endpoint.
 * `region` is a text field (ids in `ALIYUN_NLS_REGIONS`); unknown values fall back.
 */
export interface AliyunNlsTranscriptionConfig {
  accessKeyId?: string
  accessKeySecret?: string
  appKey?: string
  region?: AliyunNlsRegion
}

const aliyunNlsFields = {
  accessKeyId: providerSecretField('aliyun-nls-transcription', 'access-key-id'),
  accessKeySecret: providerSecretField('aliyun-nls-transcription', 'access-key-secret'),
  appKey: providerSecretField('aliyun-nls-transcription', 'app-key'),
  region: providerTextField('aliyun-nls-transcription', 'region', { default: defaultRegion, section: 'advanced' }),
} satisfies ProviderFormFields<AliyunNlsTranscriptionConfig>

function toString(value: unknown): string {
  return typeof value === 'string'
    ? value.trim()
    : ''
}

export const providerAliyunNlsTranscription = defineProvider<AliyunNlsTranscriptionConfig>({
  id: 'aliyun-nls-transcription',
  name: 'Aliyun NLS',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.aliyun-nls.title'),
  description: 'Multilingual Powerhouse - Robust real-time STT with deep Chinese dialect support',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.aliyun-nls-transcription.description'),
  tasks: [
    'speech-to-text',
    'automatic-speech-recognition',
    'asr',
    'stt',
    'streaming-transcription',
  ],
  icon: 'i-lobe-icons:alibabacloud',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  fields: aliyunNlsFields,

  /**
   * Socket transport. The hearing store calls it instead of the generation path, and
   * finds it by provider id.
   */
  streamTranscription: options => streamAliyunTranscription(options as Parameters<typeof streamAliyunTranscription>[0]),

  createProvider(config) {
    const accessKeyId = toString(config.accessKeyId)
    const accessKeySecret = toString(config.accessKeySecret)
    const appKey = toString(config.appKey)
    const region = toString(config.region)
    const resolvedRegion = aliyunNlsRegions.has(region)
      ? region as AliyunNlsRegion
      : defaultRegion

    if (!accessKeyId || !accessKeySecret || !appKey)
      throw new Error('Aliyun NLS credentials are incomplete.')

    const provider = createAliyunNlsStreamProvider(accessKeyId, accessKeySecret, appKey, { region: resolvedRegion })

    // The transcription surface reuses the vendor's speech client: NLS streams audio in
    // and transcripts out over the same socket, and these session options are the ones
    // the UI's realtime transcriber expects.
    return {
      transcription: (model: string, extraOptions?: AliyunRealtimeSpeechExtraOptions) => provider.speech(model, {
        ...extraOptions,
        sessionOptions: {
          format: 'pcm',
          sample_rate: 16000,
          enable_punctuation_prediction: true,
          enable_intermediate_result: true,
          enable_words: true,
          ...extraOptions?.sessionOptions,
        },
      }),
    } as TranscriptionProviderWithExtraOptions<string, AliyunRealtimeSpeechExtraOptions>
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: defaultModel,
        name: 'Aliyun NLS Realtime',
        provider: 'aliyun-nls-transcription',
        description: 'Realtime streaming transcription using Aliyun NLS.',
        contextLength: 0,
        deprecated: false,
      },
    ],
  },

  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'aliyun-nls-transcription:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const errors: Array<{ error: unknown }> = []

          const accessKeyId = toString(config.accessKeyId)
          const accessKeySecret = toString(config.accessKeySecret)
          const appKey = toString(config.appKey)
          const region = toString(config.region)

          if (!accessKeyId) {
            errors.push({
              error: new Error('Access Key ID is required.'),
            })
          }
          if (!accessKeySecret) {
            errors.push({
              error: new Error('Access Key Secret is required.'),
            })
          }
          if (!appKey) {
            errors.push({
              error: new Error('App Key is required.'),
            })
          }
          if (region && !aliyunNlsRegions.has(region)) {
            errors.push({
              error: new Error('Region is invalid.'),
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
    transcription: {
      protocol: 'websocket',
      generateOutput: false,
      streamOutput: true,
      streamInput: true,
    },
  },
})
