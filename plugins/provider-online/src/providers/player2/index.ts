import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import type { ModelInfo } from '../../types'

import { createPlayer2 } from '@xsai-ext/providers/special/create'

import { baseUrlField } from '../../fields'
import { defineProvider } from '../registry'

/**
 * Chat endpoint the user runs locally (`player2.game`) on localhost. It takes a static
 * game key rather than a credential, so `requiresCredentials: false`.
 */
export interface Player2Config {
  baseUrl?: string
}

const player2Fields = {
  baseUrl: baseUrlField('http://localhost:4315/v1/'),
} satisfies ProviderFormFields<Player2Config>

export const providerPlayer2 = defineProvider<Player2Config>({
  id: 'player2',
  name: 'Player2',
  nameLocalize: ({ t }) => t('settings.pages.providers.provider.player2.title'),
  description: 'player2.game',
  descriptionLocalize: ({ t }) => t('settings.pages.providers.provider.player2.description'),
  tasks: ['text-generation'],
  icon: 'i-lobe-icons:player2',
  requiresCredentials: false,
  business: () => ({
    pricing: 'free',
    deployment: 'local',
  }),

  fields: player2Fields,

  createProvider(config) {
    const baseUrl = typeof config.baseUrl === 'string' && config.baseUrl.trim()
      ? config.baseUrl.trim()
      : 'http://localhost:4315/v1/'
    return createPlayer2(baseUrl)
  },

  extraMethods: {
    // Player2 serves exactly one model through its local bridge.
    listModels: async (): Promise<ModelInfo[]> => [
      { id: 'player2-model', name: 'Player2 Model', provider: 'player2' },
    ],
  },

  validationRequiredWhen: () => true,
  validators: {
    validateConfig: [
      ({ t }) => ({
        id: 'player2:check-health',
        name: t('settings.pages.providers.catalog.edit.validators.openai-compatible.check-connectivity.title'),
        validator: async (rawConfig) => {
          const config = rawConfig as Player2Config
          const baseUrl = typeof config.baseUrl === 'string' && config.baseUrl.trim()
            ? config.baseUrl.trim()
            : 'http://localhost:4315/v1/'

          let parsed: URL
          try {
            parsed = new URL(baseUrl)
          }
          catch {
            return {
              errors: [
                {
                  error: new Error('Base URL is invalid. It must be an absolute URL.'),
                },
              ],
              reason: 'Base URL is invalid. It must be an absolute URL.',
              reasonKey: '',
              valid: false,
            }
          }

          if (parsed.host.length === 0) {
            return {
              errors: [
                {
                  error: new Error('Base URL is not absolute. Try to include a scheme (http:// or https://).'),
                },
              ],
              reason: 'Base URL is not absolute. Try to include a scheme (http:// or https://).',
              reasonKey: '',
              valid: false,
            }
          }

          const healthUrl = baseUrl.endsWith('/')
            ? `${baseUrl}health`
            : `${baseUrl}/health`

          try {
            const response = await fetch(healthUrl, {
              method: 'GET',
              headers: { 'player2-game-key': 'airi' },
            })
            if (!response.ok) {
              const reason = `Player 2 returned non-ok status code: ${response.statusText}`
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

            return {
              errors: [],
              reason: '',
              reasonKey: '',
              valid: true,
            }
          }
          catch (error) {
            const reason = `Failed to reach Player 2, error: ${String(error)} occurred. If you do not have Player 2 running, please start it and try again.`
            return {
              errors: [
                { error },
              ],
              reason,
              reasonKey: '',
              valid: false,
            }
          }
        },
      }),
    ],
  },
})
