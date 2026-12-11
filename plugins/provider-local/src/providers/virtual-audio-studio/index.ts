import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { PROVIDER_SERVICES } from '@proj-airi/inference-sdk/provider-services'

import { defineProvider } from '../registry'

// A routing entry, not an engine: a virtual voice names another speech provider plus
// effects, and the speech store synthesizes with that provider. Selecting this provider
// only adds the `virtual` model identity.
export interface VirtualAudioStudioConfig {}

const virtualAudioStudioFields = {} satisfies ProviderFormFields<VirtualAudioStudioConfig>

export const providerVirtualAudioStudio = defineProvider<VirtualAudioStudioConfig>({
  id: 'virtual-audio-studio',
  name: 'Audio Studio (Virtual)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.virtual-audio-studio.title'),
  description: 'Custom Virtual Voice Provider wrapping real Speech Engines with premium audio effects.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.virtual-audio-studio.description'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-solar:music-library-bold-duotone',
  requiresCredentials: false,

  fields: virtualAudioStudioFields,

  provides: [PROVIDER_SERVICES.virtualVoiceProfiles],

  createProvider() {
    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        baseURL: 'http://virtual-audio-studio.invalid/v1/',
        model: 'virtual',
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'virtual', name: 'Virtual Engine', provider: 'virtual-audio-studio' },
    ],

    // NOTICE: the voice list is the app's saved profiles (`settings/speech/voice-profiles`);
    // a definition may not import the app store, so it is empty until the host injects them.
    listVoices: async (): Promise<VoiceInfo[]> => [],
  },

  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
