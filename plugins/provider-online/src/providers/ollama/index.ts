import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { createOllama } from '@xsai-ext/providers/create'

import { baseUrlField, commonFieldKey, headersField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators'
import { defineProvider } from '../registry'

type OllamaThinkValue = boolean | 'high' | 'low' | 'medium'
type OllamaThinkingMode = 'auto' | 'disable' | 'enable' | 'high' | 'low' | 'medium'

export interface OllamaConfig {
  baseUrl?: string
  thinkingMode?: OllamaThinkingMode
  headers?: Record<string, string>
}

const ollamaFields = {
  baseUrl: baseUrlField('http://localhost:11434/v1/'),
  thinkingMode: {
    control: 'select',
    labelKey: commonFieldKey('thinking-mode.label'),
    descriptionKey: commonFieldKey('thinking-mode.description'),
    options: [
      'auto',
      'disable',
      'enable',
      'low',
      'medium',
      'high',
    ].map(value => ({
      labelKey: commonFieldKey(`thinking-mode.options.${value}`),
      value,
    })),
    default: 'auto',
    section: 'advanced',
  },
  headers: headersField,
} satisfies ProviderFormFields<OllamaConfig>

function isGptOssModel(model: string): boolean {
  return model.toLowerCase().includes('gpt-oss')
}

function normalizeOllamaThinkingMode(value: unknown): OllamaThinkingMode {
  switch (value) {
    case 'auto':
    case 'disable':
    case 'enable':
    case 'high':
    case 'low':
    case 'medium':
      return value
    default:
      return 'auto'
  }
}

export function resolveOllamaThink(model: string, modeRaw: unknown): OllamaThinkValue | undefined {
  const mode = normalizeOllamaThinkingMode(modeRaw)
  const isGptOss = isGptOssModel(model)

  switch (mode) {
    case 'auto':
      return undefined
    case 'disable':
      // NOTICE: GPT-OSS ignores boolean `think`, so "disable" degrades to `low`.
      return isGptOss ? 'low' : false
    case 'enable':
      // NOTICE: GPT-OSS requires levels; map generic "enable" to medium effort.
      return isGptOss ? 'medium' : true
    case 'low':
    case 'medium':
    case 'high':
      return mode
    default:
      return undefined
  }
}

export const providerOllama = defineProvider<OllamaConfig>({
  id: 'ollama',
  order: 2,
  requiresCredentials: false,
  name: 'Ollama',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.ollama.title'),
  description: 'Private & Local - Run Llama, Mistral, and more on your machine',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.ollama.description'),
  tasks: ['chat', 'vision'],
  icon: 'i-lobe-icons:ollama',

  fields: ollamaFields,

  /** Pointing at a running endpoint is enough to count the app as set up. */
  essential: true,

  createProvider(config) {
    const baseProvider = createOllama('', config.baseUrl)

    return {
      ...baseProvider,
      chat(model: string) {
        const chatOptions = baseProvider.chat(model)
        const think = resolveOllamaThink(model, config.thinkingMode)

        if (think === undefined)
          return chatOptions

        return { ...chatOptions, think }
      },
    }
  },
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'ollama:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: async (config) => {
          const errors: Array<{ error: unknown }> = []
          const baseUrl = typeof config.baseUrl === 'string'
            ? config.baseUrl.trim()
            : ''

          if (!baseUrl) {
            errors.push({
              error: new Error('Base URL is required.'),
            })
          }

          if (baseUrl) {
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
    validateProvider: createOpenAICompatibleValidators({
      checks: ['connectivity', 'model_list'],
      schedule: {
        mode: 'interval',
        intervalMs: 15_000,
      },
      connectivityFailureReason: ({ errorMessage }) =>
        `Failed to reach Ollama server, error: ${errorMessage} occurred.\n\nIf you are using Ollama locally, this is likely the CORS (Cross-Origin Resource Sharing) security issue, where you will need to set OLLAMA_ORIGINS=* or OLLAMA_ORIGINS=https://airi.moeru.ai,http://localhost environment variable before launching Ollama server to make this work.`,
    })!.validateProvider,
  },
  business: ({ t }) => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
    troubleshooting: {
      validators: {
        openaiCompatibleCheckConnectivity: {
          label: t('settings.pages.providers.catalog.edit.providers.provider.ollama.troubleshooting.validators.openai-compatible-check-connectivity.label'),
          content: t('settings.pages.providers.catalog.edit.providers.provider.ollama.troubleshooting.validators.openai-compatible-check-connectivity.content'),
        },
      },
    },
  }),
})
