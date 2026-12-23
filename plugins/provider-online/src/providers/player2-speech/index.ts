import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo, VoiceInfo } from '../../types'

import { createPlayer2 } from '@xsai-ext/providers/special/create'

import { baseUrlField } from '../../fields'
import { defineProvider } from '../registry'

// Player2 runs on the user's machine next to the game, so the default endpoint is a
// loopback URL and there is no API key — the game key below is a fixed client id.
const defaultBaseUrl = 'http://localhost:4315/v1/'
const gameKey = 'airi'

export interface Player2Config {
  baseUrl?: string
}

const player2Fields = {
  baseUrl: baseUrlField(defaultBaseUrl),
} satisfies ProviderFormFields<Player2Config>

type Player2Language
  = | 'american_english'
    | 'british_english'
    | 'japanese'
    | 'mandarin_chinese'
    | 'spanish'
    | 'french'
    | 'hindi'
    | 'italian'
    | 'brazilian_portuguese'

interface Player2Voice {
  id: string
  name: string
  gender: string
  language: Player2Language
}

const languageByPlayer2Language: Record<Player2Language, { code: string, title: string }> = {
  american_english: { code: 'en', title: 'English' },
  british_english: { code: 'en', title: 'English' },
  japanese: { code: 'ja', title: 'Japanese' },
  mandarin_chinese: { code: 'zh', title: 'Chinese' },
  spanish: { code: 'es', title: 'Spanish' },
  french: { code: 'fr', title: 'French' },
  hindi: { code: 'hi', title: 'Hindi' },
  italian: { code: 'it', title: 'Italian' },
  brazilian_portuguese: { code: 'pt', title: 'Portuguese' },
}

function resolveBaseUrl(config: Player2Config): string {
  return typeof config.baseUrl === 'string' && config.baseUrl.trim()
    ? config.baseUrl.trim()
    : defaultBaseUrl
}

export const providerPlayer2Speech = defineProvider<Player2Config>({
  id: 'player2-speech',
  name: 'Player2 Speech',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.player2.title'),
  description: 'Game-Ready AI - High-fidelity character voices with zero developer costs and revenue sharing',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.player2-speech.description'),
  tasks: ['text-to-speech'],
  icon: 'i-lobe-icons:player2',
  business: () => ({
    pricing: 'free',
    deployment: 'cloud',
  }),

  fields: player2Fields,

  createProvider(config) {
    return createPlayer2(resolveBaseUrl(config), gameKey)
  },

  extraMethods: {
    listModels: async (): Promise<ModelInfo[]> => [
      {
        id: 'player2-tts',
        name: 'Player2 Speech',
        provider: 'player2-speech',
        description: 'Default model for Player2 speech endpoint',
      },
    ],
    listVoices: async (config): Promise<VoiceInfo[]> => {
      const baseUrl = resolveBaseUrl(config).replace(/\/$/, '')
      const response = await fetch(`${baseUrl}/tts/voices`)
      if (!response.ok)
        throw new Error(`Player2 voices: ${response.status} ${response.statusText}`)

      const { voices } = await response.json() as { voices: Player2Voice[] }
      return (voices ?? []).map(voice => ({
        id: voice.id,
        name: voice.name,
        provider: 'player2-speech',
        gender: voice.gender,
        languages: [languageByPlayer2Language[voice.language]],
      }))
    },
  },

  // The desktop app is either running next to the browser or it is not; a probe is the
  // only thing that can tell the user which, and there is no credential to gate it.
  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'player2-speech:check-config',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-config.title'),
        validator: (config) => {
          const errors: Array<{ error: unknown }> = []

          try {
            const parsed = new URL(resolveBaseUrl(config as Player2Config))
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
        id: 'player2-speech:check-connectivity',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-connectivity.title'),
        validator: async (config) => {
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 5000)

          try {
            const response = await fetch(`${resolveBaseUrl(config as Player2Config)}health`, {
              method: 'GET',
              headers: { 'player2-game-key': gameKey },
              signal: controller.signal,
            })

            if (!response.ok) {
              const reason = `Player2 speech unreachable: HTTP ${response.status} ${response.statusText}`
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
            const reason = `Player2 speech connection failed: ${String(error)}`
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
  capabilities: {
    speech: {
      supportsSSML: false,
      supportsPitch: false,
    },
  },
})
