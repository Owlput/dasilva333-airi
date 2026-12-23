import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'

import type { ModelInfo, VoiceInfo } from '../../types'
import type { VoicevoxSynthesisParameters } from '../voicevox/engine'

import { errorMessageFrom } from '@moeru/std'

import { baseUrlField, speechFieldKey } from '../../fields'
import { defineProvider } from '../registry'
import { fetchEngineVersion, fetchSpeakers, synthesizeSpeech } from '../voicevox/engine'

const defaultBaseUrl = 'http://localhost:10101/'

/**
 * The engine's synthesis scales, flat. The form draws one control per config variable,
 * so the four scales are declared individually and `createProvider` re-nests them.
 */
export interface AivisSpeechConfig {
  baseUrl?: string
  intonation?: number
  pitch?: number
  speed?: number
  volume?: number
}

const aivisSpeechFields = {
  baseUrl: baseUrlField(defaultBaseUrl),
  intonation: {
    control: 'range',
    labelKey: `${speechFieldKey('intonation')}.label`,
    descriptionKey: `${speechFieldKey('intonation')}.description`,
    min: 0,
    max: 2,
    step: 0.05,
    default: 1,
    section: 'advanced',
  },
  pitch: {
    control: 'range',
    labelKey: `${speechFieldKey('pitch')}.label`,
    descriptionKey: `${speechFieldKey('pitch')}.description`,
    min: -0.15,
    max: 0.15,
    step: 0.01,
    default: 0,
    section: 'advanced',
  },
  speed: {
    control: 'range',
    labelKey: `${speechFieldKey('speed')}.label`,
    descriptionKey: `${speechFieldKey('speed')}.description`,
    min: 0.5,
    max: 2,
    step: 0.05,
    default: 1,
    section: 'advanced',
  },
  volume: {
    control: 'range',
    labelKey: `${speechFieldKey('volume')}.label`,
    descriptionKey: `${speechFieldKey('volume')}.description`,
    min: 0,
    max: 2,
    step: 0.05,
    default: 1,
    section: 'advanced',
  },
} satisfies ProviderFormFields<AivisSpeechConfig>

function resolveBaseUrl(config: AivisSpeechConfig): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
}

function resolveSynthesisParameters(config: AivisSpeechConfig): VoicevoxSynthesisParameters {
  return {
    intonation: config.intonation ?? 1,
    pitch: config.pitch ?? 0,
    speed: config.speed ?? 1,
    volume: config.volume ?? 1,
  }
}

/**
 * AivisSpeech is a VOICEVOX-compatible engine, so it drives the same HTTP contract from
 * `../voicevox/engine` (audio_query -> synthesis) and only differs in host, port and the
 * voice catalog it reports.
 */
export const providerAivisSpeech = defineProvider<AivisSpeechConfig>({
  id: 'aivis-speech',
  name: 'AivisSpeech',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.aivis-speech.title'),
  description: 'aivis-project.com',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.aivis-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:speaker',
  requiresCredentials: false,

  fields: aivisSpeechFields,

  createProvider(config) {
    const baseUrl = resolveBaseUrl(config)
    const parameters = resolveSynthesisParameters(config)

    const provider: SpeechProviderWithExtraOptions<string, Record<string, unknown>> = {
      speech: () => ({
        // NOTICE: The engine has no OpenAI-shaped `/audio/speech` route, so the request is
        // answered by `fetch` below and this base URL is never requested.
        baseURL: 'http://voicevox-family.invalid/v1/',
        model: 'default',
        fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (!init?.body || typeof init.body !== 'string')
            throw new Error('Invalid speech request body')

          const body = JSON.parse(init.body) as { input?: string, voice?: string }
          if (!body.voice)
            throw new Error('No voice selected. Pick a character in the speech settings.')

          const wav = await synthesizeSpeech(
            baseUrl,
            {
              parameters,
              styleId: body.voice,
              text: body.input ?? '',
            },
            { signal: init?.signal ?? undefined },
          )

          return new Response(wav, {
            headers: { 'Content-Type': 'audio/wav' },
            status: 200,
          })
        },
      }),
    }

    return provider
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'default',
        name: 'AivisSpeech Engine',
        provider: 'aivis-speech',
        contextLength: 0,
        deprecated: false,
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const baseUrl = resolveBaseUrl(config)
      try {
        const speakers = await fetchSpeakers(baseUrl)
        return speakers.flatMap(speaker => (speaker.styles ?? []).map(style => ({
          id: String(style.id),
          name: `${speaker.name} / ${style.name}`,
          provider: 'aivis-speech',
          languages: [
            { code: 'ja', title: 'Japanese' },
          ],
        })))
      }
      catch {
        return []
      }
    },
  },

  // Always validated: the engine is the user's own box, so the probe is the only thing
  // that can tell them it is not running.
  validationRequiredWhen: () => true,
  validators: {
    validateProvider: [
      ({ t }) => ({
        id: 'aivis-speech:check-connectivity',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-connectivity.title'),
        validator: async (config) => {
          const baseUrl = resolveBaseUrl(config)
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 5000)

          try {
            await fetchEngineVersion(baseUrl, { signal: controller.signal })
          }
          catch (error) {
            const reason = `Cannot reach AivisSpeech engine: ${errorMessageFrom(error) ?? ('Unknown error')}\nMake sure the engine is running on ${baseUrl}.`
            return {
              errors: [
                {
                  error: error instanceof Error
                    ? error
                    : new Error(reason),
                },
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
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
