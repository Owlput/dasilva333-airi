import { describe, expect, it } from 'vitest'

import { providerCometApiTranscription } from './index'

const mockT = (key: string) => key

interface ConfigField {
  safeParse: (value: unknown) => { success: boolean, data?: unknown }
}

interface ConfigSchema {
  shape: Record<string, ConfigField>
}

const configSchema = providerCometApiTranscription.createProviderConfig({ t: mockT }) as unknown as ConfigSchema

/**
 * The config form is drawn from this schema, so the defaults it carries are the values
 * the form starts from. `safeParse(undefined)` reads them back without a form.
 */
function derivedDefaults(schema: ConfigSchema): Record<string, unknown> {
  const defaults: Record<string, unknown> = {}

  for (const [field, definition] of Object.entries(schema.shape)) {
    const result = definition.safeParse(undefined)
    if (result.success)
      defaults[field] = result.data
  }

  return defaults
}

describe('providerCometApiTranscription', () => {
  it('defaults the base URL to the CometAPI endpoint', () => {
    const defaults = derivedDefaults(configSchema)

    expect(defaults.baseUrl).toBe('https://api.cometapi.com/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('creates a provider with both model and transcription functions', async () => {
    const provider = await providerCometApiTranscription.createProvider({ apiKey: 'comet-key' }) as any

    expect(typeof provider.model).toBe('function')
    expect(typeof provider.transcription).toBe('function')
  })

  it('names no models itself: the merged model provider answers the live listing', () => {
    expect(providerCometApiTranscription.extraMethods?.listModels).toBeUndefined()
  })

  it('declares request/response transcription over HTTP', () => {
    expect(providerCometApiTranscription.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })
})
