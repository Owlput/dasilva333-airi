import type { UnVolcengineOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnVolcengine, listVoices } from 'unspeech'
import { z } from 'zod'

import { defineProvider } from '../registry'

// Volcengine is spoken to through the public unspeech proxy, which is why the default
// endpoint is unspeech's and not ByteDance's own API host.
const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

const volcengineConfigSchema = z.object({
  apiKey: z
    .string('API Key')
    .optional(),
  baseUrl: z
    .string('Base URL')
    .optional()
    .default(defaultBaseUrl),
  // The Volcengine app id travels with the request as an extra option rather than as a
  // credential the proxy needs, so it lives next to the API key in one nested object.
  app: z
    .object({
      appId: z.string('App ID').optional(),
    })
    .optional(),
})

type VolcengineConfig = z.input<typeof volcengineConfigSchema>

function resolveBaseUrl(config: VolcengineConfig): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim() ? config.baseUrl.trim() : defaultBaseUrl
}

function resolveAppId(config: VolcengineConfig): string {
  return typeof config.app?.appId === 'string' ? config.app.appId.trim() : ''
}

export const providerVolcengine = defineProvider<VolcengineConfig>({
  id: 'volcengine',
  name: 'Volcengine',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.volcengine.title'),
  description: 'Emotional Expression - Cutting-edge ByteDance speech tech for natural interactions',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.volcengine.description'),
  tasks: ['text-to-speech'],
  iconColor: 'i-lobe-icons:volcengine',
  business: () => ({
    pricing: 'paid',
    deployment: 'cloud',
  }),

  createProviderConfig: ({ t }) => volcengineConfigSchema.extend({
    apiKey: volcengineConfigSchema.shape.apiKey.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.api-key.placeholder'),
      type: 'password',
    }),
    baseUrl: volcengineConfigSchema.shape.baseUrl.meta({
      labelLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label'),
      descriptionLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description'),
      placeholderLocalized: t('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder'),
    }),
  }),

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    return createUnVolcengine(apiKey, resolveBaseUrl(config))
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'v1', name: 'v1', provider: 'volcengine' },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
      const provider = createUnVolcengine(apiKey, resolveBaseUrl(config)) as VoiceProviderWithExtraOptions<UnVolcengineOptions>

      const voices = await listVoices({
        ...provider.voice(),
      })

      return voices.map(voice => ({
        id: voice.id,
        name: voice.name,
        provider: 'volcengine',
        previewURL: voice.preview_audio_url,
        languages: voice.languages,
        gender: voice.labels?.gender,
      }))
    },
  },

  // The app id is Volcengine's own routing key; without it the proxy answers with a
  // plain 400 the user cannot act on, so it is checked here instead.
  validators: {
    validateConfig: [({ t }) => ({
      id: 'volcengine:check-config',
      name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
      validator: (config) => {
        const resolved = config as VolcengineConfig
        const errors: Array<{ error: unknown }> = []

        if (typeof resolved.apiKey !== 'string' || !resolved.apiKey.trim())
          errors.push({ error: new Error('API key is required.') })
        if (!resolveAppId(resolved))
          errors.push({ error: new Error('App ID is required.') })

        try {
          const parsed = new URL(resolveBaseUrl(resolved))
          if (!parsed.host)
            errors.push({ error: new Error('Base URL is not absolute. Check your input.') })
        }
        catch {
          errors.push({ error: new Error('Base URL is invalid. It must be an absolute URL.') })
        }

        return {
          errors,
          reason: errors.length > 0 ? errors.map(item => (item.error as Error).message).join(', ') : '',
          reasonKey: '',
          valid: errors.length === 0,
        }
      },
    })],
  },
})
