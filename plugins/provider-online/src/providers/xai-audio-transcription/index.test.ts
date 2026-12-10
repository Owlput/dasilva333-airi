import { describe, expect, it } from 'vitest'

import { providerXAIAudioTranscription } from './index'

const mockT = (key: string) => key

interface ConfigField {
  safeParse: (value: unknown) => { success: boolean, data?: unknown }
}

interface ConfigSchema {
  shape: Record<string, ConfigField>
}

const configSchema = providerXAIAudioTranscription.createProviderConfig({ t: mockT }) as unknown as ConfigSchema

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

describe('providerXAIAudioTranscription', () => {
  it('defaults the base URL to the xAI API', () => {
    const defaults = derivedDefaults(configSchema)

    expect(defaults.baseUrl).toBe('https://api.x.ai/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('creates a provider with both model and transcription functions', async () => {
    const provider = await providerXAIAudioTranscription.createProvider({ apiKey: 'xai-key' }) as any

    expect(typeof provider.model).toBe('function')
    expect(typeof provider.transcription).toBe('function')
  })

  it('lists the single Grok transcribe model', async () => {
    const models = await providerXAIAudioTranscription.extraMethods!.listModels!({} as any, {} as any)

    expect(models).toHaveLength(1)
    expect(models[0].id).toBe('grok-2-transcribe')
  })

  it('declares request/response transcription over HTTP', () => {
    expect(providerXAIAudioTranscription.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })
})
