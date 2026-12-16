import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { ListVoicesOptions, UnVolcengineOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnVolcengine, listVoices } from 'unspeech'

import { apiKeyField, baseUrlField, providerTextField } from '../../fields'
import { defineProvider } from '../registry'

// Routed through the public unspeech proxy, so this is unspeech's host, not ByteDance's.
const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

/**
 * Volcengine config. `appId` is a flat variable; `createProvider` re-nests it for
 * unspeech.
 */
export interface VolcengineConfig {
  apiKey?: string
  baseUrl?: string
  appId?: string
}

const volcengineFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
  appId: providerTextField('volcengine', 'appId'),
} satisfies ProviderFormFields<VolcengineConfig>

function resolveBaseUrl(config: VolcengineConfig): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
}

function resolveAppId(config: VolcengineConfig): string {
  return typeof config.appId === 'string'
    ? config.appId.trim()
    : ''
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

  fields: volcengineFields,

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    // `appId` is Volcengine's own routing key for the request body; unspeech's creator
    // takes only the credential and the endpoint, so it is validated above and left for
    // the caller's extra options.
    return createUnVolcengine(apiKey, resolveBaseUrl(config))
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'v1', name: 'v1', provider: 'volcengine' },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const provider = createUnVolcengine(apiKey, resolveBaseUrl(config)) as VoiceProviderWithExtraOptions<UnVolcengineOptions>

      const voice = provider.voice()
      // NOTICE: `listVoices` narrowed its `fetch` option to a string-first signature while VoiceProvider
      // still exposes the broad Fetch union; the runtime function is identical, so bridge at the boundary.
      const voices = await listVoices({ ...voice, fetch: voice.fetch as ListVoicesOptions['fetch'] })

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
    validateConfig: [
      ({ t }) => ({
        id: 'volcengine:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const resolved = config as VolcengineConfig
          const errors: Array<{ error: unknown }> = []

          if (typeof resolved.apiKey !== 'string' || !resolved.apiKey.trim()) {
            errors.push({
              error: new Error('API key is required.'),
            })
          }
          if (!resolveAppId(resolved)) {
            errors.push({
              error: new Error('App ID is required.'),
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
})
