import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerOpenAICompatibleAudioTranscription } from './index'

const mockT = (key: string) => key

interface ConfigField {
  safeParse: (value: unknown) => { success: boolean, data?: unknown }
}

interface ConfigSchema {
  shape: Record<string, ConfigField>
}

const configSchema = providerOpenAICompatibleAudioTranscription.createProviderConfig({ t: mockT }) as unknown as ConfigSchema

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

describe('providerOpenAICompatibleAudioTranscription', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('carries no default base URL: the endpoint is the user\'s to supply', () => {
    const defaults = derivedDefaults(configSchema)

    expect(defaults).toEqual({ apiKey: undefined, baseUrl: undefined })
  })

  it('creates an OpenAI provider with a transcription function', async () => {
    const provider = await providerOpenAICompatibleAudioTranscription.createProvider({ apiKey: 'gateway-key', baseUrl: 'https://gateway.example/v1/' })

    expect(typeof (provider as any).transcription).toBe('function')
  })

  it('returns no models before an endpoint and key are configured', async () => {
    const models = await providerOpenAICompatibleAudioTranscription.extraMethods!.listModels!({} as any, {} as any)

    expect(models).toEqual([])
  })

  it('keeps only transcription-shaped ids from the endpoint model list', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      object: 'list',
      data: [
        { id: 'whisper-large-v3' },
        { id: 'gpt-4o' },
        { id: 'parakeet-asr' },
        { id: 'STT-Nova' },
        { id: 'audio-transcription-fast' },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const models = await providerOpenAICompatibleAudioTranscription.extraMethods!.listModels!(
      { apiKey: 'gateway-key', baseUrl: 'https://gateway.example' },
      {} as any,
    )

    expect(models.map(model => model.id)).toEqual([
      'whisper-large-v3',
      'parakeet-asr',
      'STT-Nova',
      'audio-transcription-fast',
    ])
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('declares request/response transcription over HTTP', () => {
    expect(providerOpenAICompatibleAudioTranscription.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })
})
