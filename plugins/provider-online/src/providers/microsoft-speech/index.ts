import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { UnMicrosoftOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnMicrosoft, listVoices } from 'unspeech'
import { z } from 'zod'

import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

const microsoftConfigSchema = z.object({
  apiKey: z
    .string('API Key')
    .optional(),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
  // Azure Speech needs the resource's region to list its voices; the synthesis call
  // itself goes through unspeech, which carries the credential.
  region: z
    .string('Region')
    .optional(),
})

type MicrosoftConfig = z.input<typeof microsoftConfigSchema>

function resolveApiKey(config: MicrosoftConfig): string {
  return typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
}

function resolveBaseUrl(config: MicrosoftConfig): string {
  return typeof config.baseUrl === 'string' ? config.baseUrl.trim() : ''
}

export const providerMicrosoftSpeech = defineProvider<MicrosoftConfig>({
  id: 'microsoft-speech',
  name: 'Microsoft / Azure Speech',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.microsoft-speech.title'),
  description: 'Enterprise Standard - Massive library of high-quality neural voices',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.microsoft-speech.description'),
  tasks: ['text-to-speech'],
  iconColor: 'i-lobe-icons:microsoft',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
    beginnerRecommended: true,
  }),

  createProviderConfig: ({ t }) => microsoftConfigSchema.extend({
    apiKey: microsoftConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: microsoftConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    return createUnMicrosoft(resolveApiKey(config), resolveBaseUrl(config)) as SpeechProviderWithExtraOptions<string, UnMicrosoftOptions>
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'v1',
        name: 'v1',
        provider: 'microsoft-speech',
        description: '',
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const provider = createUnMicrosoft(resolveApiKey(config), resolveBaseUrl(config)) as VoiceProviderWithExtraOptions<UnMicrosoftOptions>

      const voices = await listVoices({
        ...provider.voice({ region: config.region as string }),
      })

      return voices.map(voice => ({
        id: voice.id,
        name: voice.name,
        provider: 'microsoft-speech',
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
  capabilities: {
    speech: {
      supportsSSML: true,
      supportsPitch: true,
    },
  },
})
