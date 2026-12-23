import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'

import { defineProvider } from '../registry'

// Silence entry: keeps the OpenAI speech shape so the speech store treats it like any
// other provider, but the request never leaves the renderer and no audio is produced.
export interface SpeechNoopConfig {}

const speechNoopFields = {} satisfies ProviderFormFields<SpeechNoopConfig>

export const providerSpeechNoop = defineProvider<SpeechNoopConfig>({
  id: 'speech-noop',
  name: 'None',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.speech-noop.title'),
  description: 'No speech output.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.speech-noop.description'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-solar:volume-cross-bold-duotone',
  requiresCredentials: false,

  fields: speechNoopFields,

  /** Silence needs no configuration, so it leads the speech picker. */
  business: () => ({
    pricing: 'free',
    deployment: 'local',
    beginnerRecommended: true,
  }),

  /** A silent provider has one entry, and it names nothing. */
  taskModels: {
    speech: [
      { id: '', name: 'Mute / Silent' },
    ],
  },

  taskVoices: {
    speech: [
      { id: '', name: 'Mute / Silent', group: 'Mute' },
    ],
  },

  provides: [PROVIDER_SERVICES.silentSpeech],

  createProvider() {
    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        baseURL: 'http://speech-noop.invalid/v1/',
        model: 'noop',
      }),
    }

    return provider
  },

  // Nothing to enumerate: this provider owns neither weights nor voices.
  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [],
    listVoices: async (): Promise<VoiceInfo[]> => [],
  },

  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
