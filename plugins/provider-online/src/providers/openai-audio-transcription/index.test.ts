import { describe, expect, it } from 'vitest'

import { providerOpenAIAudioTranscription } from './index'

const mockT = (key: string) => key

interface ConfigField {
  safeParse: (value: unknown) => { success: boolean, data?: unknown }
}

interface ConfigSchema {
  shape: Record<string, ConfigField>
}

const configSchema = providerOpenAIAudioTranscription.createProviderConfig({ t: mockT }) as unknown as ConfigSchema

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

describe('providerOpenAIAudioTranscription', () => {
  it('defaults the base URL to the OpenAI API and leaves the key empty', () => {
    const defaults = derivedDefaults(configSchema)

    expect(defaults.baseUrl).toBe('https://api.openai.com/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('creates an OpenAI provider with a transcription function', async () => {
    const provider = await providerOpenAIAudioTranscription.createProvider({ apiKey: 'openai-key' })

    expect(typeof (provider as any).transcription).toBe('function')
  })

  it('lists the five OpenAI transcription models', async () => {
    const models = await providerOpenAIAudioTranscription.extraMethods!.listModels!({} as any, {} as any)

    expect(models).toHaveLength(5)
    expect(models.map(model => model.id)).toEqual([
      'gpt-4o-transcribe',
      'gpt-4o-mini-transcribe',
      'gpt-4o-mini-transcribe-2025-12-15',
      'whisper-1',
      'gpt-4o-transcribe-diarize',
    ])
  })

  it('declares request/response transcription over HTTP', () => {
    expect(providerOpenAIAudioTranscription.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })
})
