import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { ListVoicesOptions, UnAlibabaCloudOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnAlibabaCloud, listVoices } from 'unspeech'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

export interface AlibabaCloudModelStudioConfig {
  apiKey?: string
  baseUrl?: string
}

const alibabaCloudModelStudioFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<AlibabaCloudModelStudioConfig>

function resolveApiKey(config: AlibabaCloudModelStudioConfig): string {
  return typeof config.apiKey === 'string'
    ? config.apiKey.trim()
    : ''
}

function resolveBaseUrl(config: AlibabaCloudModelStudioConfig): string {
  return typeof config.baseUrl === 'string'
    ? config.baseUrl.trim()
    : ''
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

  fields: alibabaCloudModelStudioFields,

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

      const voice = provider.voice()
      // NOTICE: `listVoices` narrowed its `fetch` option to a string-first signature while VoiceProvider
      // still exposes the broad Fetch union; the runtime function is identical, so bridge at the boundary.
      const voices = await listVoices({ ...voice, fetch: voice.fetch as ListVoicesOptions['fetch'] })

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

  capabilities: {
    // Only the v2 CosyVoice model accepts SSML; v1 does not.
    speech: {
      supportsSSML: modelId => modelId === 'cosyvoice-v2',
    },
  },
})
