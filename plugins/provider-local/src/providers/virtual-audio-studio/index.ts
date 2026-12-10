import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { z } from 'zod'

import { defineProvider } from '../registry'

// "Audio Studio" is a routing entry, not an engine: a virtual voice names another
// speech provider plus the effects applied to it, and the speech store performs the
// actual synthesis with that provider. Selecting this provider therefore only adds a
// model identity (`virtual`) that the store recognizes.
const virtualAudioStudioConfigSchema = z.object({})

type VirtualAudioStudioConfig = z.input<typeof virtualAudioStudioConfigSchema>

export const providerVirtualAudioStudio = defineProvider<VirtualAudioStudioConfig>({
  id: 'virtual-audio-studio',
  name: 'Audio Studio (Virtual)',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.virtual-audio-studio.title'),
  description: 'Custom Virtual Voice Provider wrapping real Speech Engines with premium audio effects.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.virtual-audio-studio.description'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-solar:music-library-bold-duotone',
  requiresCredentials: false,

  createProviderConfig: () => virtualAudioStudioConfigSchema,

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

    // NOTICE: the voice list is the user's saved virtual voice profiles, which the
    // application owns (the speech store's `savedVoiceProfiles`, persisted under
    // `settings/speech/voice-profiles`). A definition may not import the app's store,
    // so the catalogue is empty here until the host hands those profiles in through a
    // runtime hook — the same seam `@proj-airi/provider-online` uses for shared
    // credentials.
    listVoices: async (): Promise<VoiceInfo[]> => [],
  },

  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
