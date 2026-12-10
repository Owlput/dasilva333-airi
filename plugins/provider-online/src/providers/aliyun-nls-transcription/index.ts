import type { TranscriptionProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo } from '../../types'
import type { AliyunRealtimeSpeechExtraOptions } from './stream-transcription'
import type { AliyunNlsRegion } from './transport'

import { z } from 'zod'

import { defineProvider } from '../registry'
import { createAliyunNLSProvider as createAliyunNlsStreamProvider } from './stream-transcription'
import { ALIYUN_NLS_REGIONS } from './transport'

const defaultRegion: AliyunNlsRegion = 'cn-shanghai'
const defaultModel = 'aliyun-nls-v1'

/**
 * Aliyun's realtime speech service.
 *
 * NLS is not an OpenAI-compatible endpoint: audio is pushed over a WebSocket whose
 * handshake starts with a short-lived token minted from the AccessKey pair, which is
 * why this definition ships the token signer, the socket transport and the streaming
 * session beside it instead of a single API key.
 */
const aliyunNlsConfigSchema = z.object({
  accessKeyId: z
    .string('Access Key ID'),
  accessKeySecret: z
    .string('Access Key Secret'),
  appKey: z
    .string('App Key'),
  region: z
    .enum(ALIYUN_NLS_REGIONS)
    .optional()
    .default(defaultRegion),
})

type AliyunNlsTranscriptionConfig = z.input<typeof aliyunNlsConfigSchema>

function toString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isAliyunNlsRegion(region: string): region is AliyunNlsRegion {
  return (ALIYUN_NLS_REGIONS as readonly string[]).includes(region)
}

export const providerAliyunNlsTranscription = defineProvider<AliyunNlsTranscriptionConfig>({
  id: 'aliyun-nls-transcription',
  name: 'Aliyun NLS',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.aliyun-nls.title'),
  description: 'Multilingual Powerhouse - Robust real-time STT with deep Chinese dialect support',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.aliyun-nls-transcription.description'),
  tasks: ['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt', 'streaming-transcription'],
  icon: 'i-lobe-icons:alibabacloud',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => aliyunNlsConfigSchema.extend({
    accessKeyId: aliyunNlsConfigSchema.shape.accessKeyId.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    accessKeySecret: aliyunNlsConfigSchema.shape.accessKeySecret.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    appKey: aliyunNlsConfigSchema.shape.appKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    // No i18n key exists for an Aliyun region label; the options are the region ids
    // themselves so the field still reads correctly and cannot be typed wrong.
    region: aliyunNlsConfigSchema.shape.region.meta({
      section: 'advanced',
      type: 'select',
      options: ALIYUN_NLS_REGIONS.map(region => ({ label: region, value: region })),
    }),
  }),

  createProvider(config) {
    const accessKeyId = toString(config.accessKeyId)
    const accessKeySecret = toString(config.accessKeySecret)
    const appKey = toString(config.appKey)
    const region = toString(config.region)
    const resolvedRegion = isAliyunNlsRegion(region) ? region : defaultRegion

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
    validateConfig: [({ t }) => ({
      id: 'aliyun-nls-transcription:check-config',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
      validator: (config) => {
        const errors: Array<{ error: unknown }> = []

        const accessKeyId = toString(config.accessKeyId)
        const accessKeySecret = toString(config.accessKeySecret)
        const appKey = toString(config.appKey)
        const region = toString(config.region)

        if (!accessKeyId)
          errors.push({ error: new Error('Access Key ID is required.') })
        if (!accessKeySecret)
          errors.push({ error: new Error('Access Key Secret is required.') })
        if (!appKey)
          errors.push({ error: new Error('App Key is required.') })
        if (region && !isAliyunNlsRegion(region))
          errors.push({ error: new Error('Region is invalid.') })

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
    transcription: {
      protocol: 'websocket',
      generateOutput: false,
      streamOutput: true,
      streamInput: true,
    },
  },
})
