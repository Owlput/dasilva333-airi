import { describe, expect, it } from 'vitest'

import { providerDeepgramTranscription } from './index'

const mockT = (key: string) => key

interface ConfigField {
  safeParse: (value: unknown) => { success: boolean, data?: unknown }
}

interface ConfigSchema {
  shape: Record<string, ConfigField>
}

const configSchema = providerDeepgramTranscription.createProviderConfig({ t: mockT }) as unknown as ConfigSchema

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

describe('providerDeepgramTranscription', () => {
  it('defaults the base URL to the Deepgram OpenAI-compatible route', () => {
    const defaults = derivedDefaults(configSchema)

    expect(defaults.baseUrl).toBe('https://api.deepgram.com/v1/openai/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('creates a provider with a transcription function', async () => {
    const provider = await providerDeepgramTranscription.createProvider({ apiKey: 'deepgram-key' })

    expect(typeof (provider as any).transcription).toBe('function')
  })

  it('lists the three Nova models', async () => {
    const models = await providerDeepgramTranscription.extraMethods!.listModels!({} as any, {} as any)

    expect(models).toHaveLength(3)
    expect(models.map(model => model.id)).toEqual(['nova-3', 'nova-2', 'nova-2-general'])
  })

  it('is a free-tier, beginner-recommended cloud vendor', () => {
    expect(providerDeepgramTranscription.business!({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'cloud',
      beginnerRecommended: true,
      consoleUrl: 'https://console.deepgram.com/',
    })
  })

  it('declares request/response transcription over HTTP', () => {
    expect(providerDeepgramTranscription.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })
})
