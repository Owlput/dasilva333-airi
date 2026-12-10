import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'

import { z } from 'zod'

import { defineProvider } from '../registry'

// The deliberate silence entry. It keeps the OpenAI speech shape so the speech store
// can treat it like any other provider, but nothing is behind it: the request never
// leaves the renderer and no audio is produced.
const speechNoopConfigSchema = z.object({})

type SpeechNoopConfig = z.input<typeof speechNoopConfigSchema>

export const providerSpeechNoop = defineProvider<SpeechNoopConfig>({
  id: 'speech-noop',
  name: 'None',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.speech-noop.title'),
  description: 'No speech output.',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.speech-noop.description'),
  tasks: ['text-to-speech', 'tts'],
  icon: 'i-solar:volume-cross-bold-duotone',
  requiresCredentials: false,

  createProviderConfig: () => speechNoopConfigSchema,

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
