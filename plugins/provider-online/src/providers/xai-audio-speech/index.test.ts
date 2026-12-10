import { describe, expect, it } from 'vitest'

import { providerXaiAudioSpeech } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once `apiKey` is absent.
function readConfigDefaults() {
  const schema = providerXaiAudioSpeech.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerXaiAudioSpeech', () => {
  it('derives the xAI base URL and no API key default', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('https://api.x.ai/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('merges the model and speech surfaces on the resolved base URL', async () => {
    const provider = await providerXaiAudioSpeech.createProvider({ apiKey: 'xai-key' } as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(typeof provider.model).toBe('function')
    expect(provider.speech('grok-2-tts').baseURL).toBe('https://api.x.ai/v1/')
  })

  it('lists the six voices and the single TTS model', async () => {
    const voices = await providerXaiAudioSpeech.extraMethods!.listVoices!({} as any, {} as any)
    const models = await providerXaiAudioSpeech.extraMethods!.listModels!({} as any, {} as any)

    expect(voices).toHaveLength(6)
    expect(voices.map(voice => voice.id)).toEqual(expect.arrayContaining(['Ara', 'Leo']))
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ id: 'grok-2-tts' })
  })
})
