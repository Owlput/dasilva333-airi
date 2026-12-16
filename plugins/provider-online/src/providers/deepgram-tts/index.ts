import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { ListVoicesOptions, UnDeepgramOptions, VoiceProviderWithExtraOptions } from 'unspeech'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createUnDeepgram, listVoices } from 'unspeech'

import { apiKeyField, baseUrlField } from '../../fields'
import { createOpenAICompatibleValidators } from '../../validators/openai-compatible'
import { defineProvider } from '../registry'

// Routed through the public unspeech proxy, so this is unspeech's host, not Deepgram's.
const defaultBaseUrl = 'https://unspeech.hyp3r.link/v1/'

export interface DeepgramConfig {
  apiKey?: string
  baseUrl?: string
}

const deepgramFields = {
  apiKey: apiKeyField,
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<DeepgramConfig>

function resolveBaseUrl(config: DeepgramConfig): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
}

export const providerDeepgramTts = defineProvider<DeepgramConfig>({
  id: 'deepgram-tts',
  name: 'Deepgram',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-tts.title'),
  description: 'deepgram.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.deepgram-tts.description'),
  tasks: ['text-to-speech'],
  icon: 'i-simple-icons:deepgram',

  fields: deepgramFields,

  /** The voices the vendor ships, offered before its `ListVoices` round-trip runs. */
  taskVoices: {
    speech: [
      {
        id: 'aura-2-amalthea-en',
        name: 'Amalthea',
        gender: 'Female',
        accent: 'PH',
        description: 'Young Adult, Filipino, Cheerful, engaging and natural.',
      },
      {
        id: 'aura-2-andromeda-en',
        name: 'Andromeda',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Casual, expressive.',
      },
      {
        id: 'aura-2-apollo-en',
        name: 'Apollo',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Confident, comfortable.',
      },
      {
        id: 'aura-2-arcas-en',
        name: 'Arcas',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Natural, smooth, clear.',
      },
      {
        id: 'aura-2-aries-en',
        name: 'Aries',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Warm, energetic, caring.',
      },
      {
        id: 'aura-2-asteria-en',
        name: 'Asteria',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Clear, confident, energetic.',
      },
      {
        id: 'aura-2-athena-en',
        name: 'Athena',
        gender: 'Female',
        accent: 'US',
        description: 'Mature, American, Calm, smooth, professional.',
      },
      {
        id: 'aura-2-atlas-en',
        name: 'Atlas',
        gender: 'Male',
        accent: 'US',
        description: 'Mature, American, Enthusiastic, confident, friendly.',
      },
      {
        id: 'aura-2-aurora-en',
        name: 'Aurora',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Cheerful, expressive, energetic.',
      },
      {
        id: 'aura-2-callista-en',
        name: 'Callista',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Clear, energetic, smooth.',
      },
      {
        id: 'aura-2-cora-en',
        name: 'Cora',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Smooth, melodic, caring.',
      },
      {
        id: 'aura-2-cordelia-en',
        name: 'Cordelia',
        gender: 'Female',
        accent: 'US',
        description: 'Young Adult, American, Approachable, warm.',
      },
      {
        id: 'aura-2-delia-en',
        name: 'Delia',
        gender: 'Female',
        accent: 'US',
        description: 'Young Adult, American, Casual, friendly, breathy.',
      },
      {
        id: 'aura-2-draco-en',
        name: 'Draco',
        gender: 'Male',
        accent: 'UK',
        description: 'Adult, British, Warm, trustworthy, baritone.',
      },
      {
        id: 'aura-2-electra-en',
        name: 'Electra',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Professional, engaging.',
      },
      {
        id: 'aura-2-harmonia-en',
        name: 'Harmonia',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Empathetic, clear, calm.',
      },
      {
        id: 'aura-2-helena-en',
        name: 'Helena',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Caring, natural, friendly, raspy.',
      },
      {
        id: 'aura-2-hera-en',
        name: 'Hera',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Smooth, warm, professional.',
      },
      {
        id: 'aura-2-hermes-en',
        name: 'Hermes',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Expressive, engaging, professional.',
      },
      {
        id: 'aura-2-hyperion-en',
        name: 'Hyperion',
        gender: 'Male',
        accent: 'AU',
        description: 'Adult, Australian, Caring, warm, empathetic.',
      },
      {
        id: 'aura-2-iris-en',
        name: 'Iris',
        gender: 'Female',
        accent: 'US',
        description: 'Young Adult, American, Cheerful, positive, approachable.',
      },
      {
        id: 'aura-2-janus-en',
        name: 'Janus',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, Southern American, Smooth, trustworthy.',
      },
      {
        id: 'aura-2-juno-en',
        name: 'Juno',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Natural, engaging, breathy.',
      },
      {
        id: 'aura-2-jupiter-en',
        name: 'Jupiter',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Expressive, baritone.',
      },
      {
        id: 'aura-2-luna-en',
        name: 'Luna',
        gender: 'Female',
        accent: 'US',
        description: 'Young Adult, American, Friendly, natural, engaging.',
      },
      {
        id: 'aura-2-mars-en',
        name: 'Mars',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Smooth, patient, trustworthy.',
      },
      {
        id: 'aura-2-minerva-en',
        name: 'Minerva',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Positive, friendly, natural.',
      },
      {
        id: 'aura-2-neptune-en',
        name: 'Neptune',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Professional, patient, polite.',
      },
      {
        id: 'aura-2-odysseus-en',
        name: 'Odysseus',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Calm, smooth, comfortable.',
      },
      {
        id: 'aura-2-ophelia-en',
        name: 'Ophelia',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Expressive, enthusiastic, cheerful.',
      },
      {
        id: 'aura-2-orion-en',
        name: 'Orion',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Approachable, comfortable, calm.',
      },
      {
        id: 'aura-2-orpheus-en',
        name: 'Orpheus',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Professional, clear, confident.',
      },
      {
        id: 'aura-2-pandora-en',
        name: 'Pandora',
        gender: 'Female',
        accent: 'UK',
        description: 'Adult, British, Smooth, calm, breathy.',
      },
      {
        id: 'aura-2-phoebe-en',
        name: 'Phoebe',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Energetic, warm, casual.',
      },
      {
        id: 'aura-2-pluto-en',
        name: 'Pluto',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Smooth, calm, empathetic, baritone.',
      },
      {
        id: 'aura-2-saturn-en',
        name: 'Saturn',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Knowledgeable, confident, baritone.',
      },
      {
        id: 'aura-2-selene-en',
        name: 'Selene',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Expressive, engaging, energetic.',
      },
      {
        id: 'aura-2-thalia-en',
        name: 'Thalia',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Clear, confident, energetic.',
      },
      {
        id: 'aura-2-theia-en',
        name: 'Theia',
        gender: 'Female',
        accent: 'AU',
        description: 'Adult, Australian, Expressive, polite, sincere.',
      },
      {
        id: 'aura-2-vesta-en',
        name: 'Vesta',
        gender: 'Female',
        accent: 'US',
        description: 'Adult, American, Natural, expressive, patient.',
      },
      {
        id: 'aura-2-zeus-en',
        name: 'Zeus',
        gender: 'Male',
        accent: 'US',
        description: 'Adult, American, Deep, trustworthy, smooth.',
      },
    ],
  },

  createProvider(config) {
    const apiKey = typeof config.apiKey === 'string'
      ? config.apiKey.trim()
      : ''
    return createUnDeepgram(apiKey, resolveBaseUrl(config)) as SpeechProviderWithExtraOptions<string, UnDeepgramOptions>
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'aura-2',
        name: 'Aura 2',
        provider: 'deepgram-tts',
        description: 'Latest generation Aura model',
      },
      {
        id: 'aura-1',
        name: 'Aura 1',
        provider: 'deepgram-tts',
        description: 'First generation Aura model',
      },
      {
        id: 'aura',
        name: 'Aura (Legacy)',
        provider: 'deepgram-tts',
        description: 'Original Aura model',
        deprecated: true,
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const apiKey = typeof config.apiKey === 'string'
        ? config.apiKey.trim()
        : ''
      const provider = createUnDeepgram(apiKey, resolveBaseUrl(config)) as VoiceProviderWithExtraOptions<UnDeepgramOptions>

      const voice = provider.voice()
      // NOTICE: `listVoices` narrowed its `fetch` option to a string-first signature while VoiceProvider
      // still exposes the broad Fetch union; the runtime function is identical, so bridge at the boundary.
      const voices = await listVoices({ ...voice, fetch: voice.fetch as ListVoicesOptions['fetch'] })

      return voices.map(voice => ({
        id: voice.id,
        name: voice.name,
        provider: 'deepgram-tts',
        description: voice.description,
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
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
