import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerMimoAudioTranscription } from './index'

const mockT = (key: string) => key

interface ConfigField {
  safeParse: (value: unknown) => { success: boolean, data?: unknown }
}

interface ConfigSchema {
  shape: Record<string, ConfigField>
}

const configSchema = providerMimoAudioTranscription.createProviderConfig({ t: mockT }) as unknown as ConfigSchema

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

describe('providerMimoAudioTranscription', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defaults the base URL and omni model', () => {
    const defaults = derivedDefaults(configSchema)

    expect(defaults.baseUrl).toBe('https://api.xiaomimimo.com/v1/')
    expect(defaults.model).toBe('mimo-v2-omni')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('creates a provider whose transcription rewrites the upload into a chat completion', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: 'hello from mimo' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const provider = await providerMimoAudioTranscription.createProvider({ apiKey: 'mimo-key' }) as any
    expect(typeof provider.transcription).toBe('function')

    const body = new FormData()
    body.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/wav' }), 'sample.wav')

    const response = await provider.transcription('mimo-v2-omni').fetch('http://unused', {
      method: 'POST',
      body,
    })

    expect(await response.json()).toEqual({ text: 'hello from mimo' })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.xiaomimimo.com/v1/chat/completions')
    expect((init as RequestInit).headers).toEqual({ 'Content-Type': 'application/json', 'api-key': 'mimo-key' })

    const request = JSON.parse((init as RequestInit).body as string)
    expect(request.model).toBe('mimo-v2-omni')
    expect(request.messages[0].content).toEqual([
      { type: 'text', text: 'Transcribe the audio content.' },
      { type: 'input_audio', input_audio: { data: 'AQID', format: 'wav' } },
    ])
  })

  it('lists the two omni models', async () => {
    const models = await providerMimoAudioTranscription.extraMethods!.listModels!({} as any, {} as any)

    expect(models).toHaveLength(2)
    expect(models.map(model => model.id)).toEqual(['mimo-v2-omni', 'mimo-v2.5'])
    expect(models[1].contextLength).toBe(1_000_000)
  })

  it('declares request/response transcription over HTTP', () => {
    expect(providerMimoAudioTranscription.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })
})
