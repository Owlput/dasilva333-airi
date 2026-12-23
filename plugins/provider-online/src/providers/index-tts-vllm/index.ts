import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProvider } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { baseUrlField, providerTextField } from '../../fields'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'http://localhost:11996/tts/'
const defaultModel = 'IndexTTS-1.5'

export interface IndexTtsConfig {
  baseUrl?: string
  model?: string
}

const indexTtsFields = {
  baseUrl: baseUrlField(defaultBaseUrl),
  model: providerTextField('index-tts-vllm', 'model', { default: defaultModel }),
} satisfies ProviderFormFields<IndexTtsConfig>

function resolveBaseUrl(config: IndexTtsConfig): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
}

function resolveModel(config: IndexTtsConfig): string {
  return typeof config.model === 'string' && config.model.trim()
    ? config.model.trim()
    : defaultModel
}

export const providerIndexTtsVllm = defineProvider<IndexTtsConfig>({
  id: 'index-tts-vllm',
  name: 'Index-TTS by Bilibili',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.index-tts-vllm.title'),
  description: 'Zero-Shot Specialist - Industrial-level controllable TTS with exceptional naturalness',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.index-tts-vllm.description'),
  tasks: ['text-to-speech'],
  iconColor: 'i-lobe-icons:bilibiliindex',
  business: () => ({
    pricing: 'free',
    deployment: 'local',
  }),

  fields: indexTtsFields,

  // OpenAI-shaped `/audio/speech`: only `baseURL` and `model` are sent, no key.
  createProvider(config) {
    const provider: SpeechProvider = {
      speech: () => ({
        baseURL: resolveBaseUrl(config),
        model: resolveModel(config),
      }),
    }
    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: defaultModel,
        name: defaultModel,
        provider: 'index-tts-vllm',
        description: 'Default model for Index-TTS vLLM deployment',
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const response = await fetch(`${resolveBaseUrl(config)}audio/voices`)
      if (!response.ok)
        throw new Error(`Failed to fetch voices: ${response.statusText}`)

      const voices = await response.json() as Record<string, unknown>
      return Object.keys(voices).map(voice => ({
        id: voice,
        name: voice,
        provider: 'index-tts-vllm',
        languages: [
          { code: 'cn', title: 'Chinese' },
          { code: 'en', title: 'English' },
        ],
      }))
    },
  },

  // Always validated: there is no credential whose absence could make a check moot, and
  // the probe is the only thing that can tell the user the server is not running.
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'index-tts-vllm:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const baseUrl = resolveBaseUrl(config as IndexTtsConfig)
          const errors: Array<{ error: unknown }> = []

          try {
            const parsed = new URL(baseUrl)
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
    validateProvider: [
      ({ t }) => ({
        id: 'index-tts-vllm:check-connectivity',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-connectivity.title'),
        validator: async (config) => {
          const baseUrl = resolveBaseUrl(config as IndexTtsConfig)
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 5000)

          try {
            const response = await fetch(`${baseUrl}audio/voices`, { signal: controller.signal })
            if (!response.ok) {
              const reason = `IndexTTS unreachable: HTTP ${response.status} ${response.statusText}`
              return {
                errors: [
                  {
                    error: new Error(reason),
                  },
                ],
                reason,
                reasonKey: '',
                valid: false,
              }
            }
          }
          catch (error) {
            const reason = `IndexTTS connection failed: ${String(error)}`
            return {
              errors: [
                { error },
              ],
              reason,
              reasonKey: '',
              valid: false,
            }
          }
          finally {
            clearTimeout(timeout)
          }

          return {
            errors: [],
            reason: '',
            reasonKey: '',
            valid: true,
          }
        },
      }),
    ],
  },
})
