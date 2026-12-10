import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { UnAlibabaCloudOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnAlibabaCloud, listVoices } from 'unspeech'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

const alibabaCloudModelStudioConfigSchema = z.object({
  apiKey: z
    .string('API Key')
    .optional(),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
})

type AlibabaCloudModelStudioConfig = z.input<typeof alibabaCloudModelStudioConfigSchema>

function resolveApiKey(config: AlibabaCloudModelStudioConfig): string {
  return typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
}

function resolveBaseUrl(config: AlibabaCloudModelStudioConfig): string {
  return typeof config.baseUrl === 'string' ? config.baseUrl.trim() : ''
}

export const providerAlibabaCloudModelStudio = defineProvider<AlibabaCloudModelStudioConfig>({
  id: 'alibaba-cloud-model-studio',
  name: 'Alibaba Cloud Model Studio',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.alibaba-cloud-model-studio.title'),
  description: 'Enterprise Voice Studio - High-performance Qwen3-TTS and CosyVoice models',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.alibaba-cloud-model-studio.description'),
  tasks: ['text-to-speech'],
  iconColor: 'i-lobe-icons:alibabacloud',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => alibabaCloudModelStudioConfigSchema.extend({
    apiKey: alibabaCloudModelStudioConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: alibabaCloudModelStudioConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    return createUnAlibabaCloud(resolveApiKey(config), resolveBaseUrl(config)) as SpeechProviderWithExtraOptions<string, UnAlibabaCloudOptions>
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'cosyvoice-v1',
        name: 'CosyVoice',
        provider: 'alibaba-cloud-model-studio',
        description: '',
      },
      {
        id: 'cosyvoice-v2',
        name: 'CosyVoice (New)',
        provider: 'alibaba-cloud-model-studio',
        description: '',
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const provider = createUnAlibabaCloud(resolveApiKey(config), resolveBaseUrl(config)) as VoiceProviderWithExtraOptions<UnAlibabaCloudOptions>

      const voices = await listVoices({
        ...provider.voice(),
      })

      return voices.map(voice => ({
        id: voice.id,
        name: voice.name,
        provider: 'alibaba-cloud-model-studio',
        compatibleModels: voice.compatible_models,
        previewURL: voice.preview_audio_url,
        languages: voice.languages,
        gender: voice.labels?.gender,
      }))
    },
  },

  validationRequiredWhen: config => !!config.apiKey?.trim(),
  validators: {
    ...createOpenAICompatibleValidators({ checks: [] }),
  },
})
