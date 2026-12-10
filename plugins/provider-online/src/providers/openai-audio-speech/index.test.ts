import { describe, expect, it } from 'vitest'

import { providerOpenAIAudioSpeech } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once `apiKey` is absent.
function readConfigDefaults() {
  const schema = providerOpenAIAudioSpeech.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerOpenAIAudioSpeech', () => {
  it('derives the OpenAI base URL from the config schema and no API key default', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('https://api.openai.com/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('builds a speech provider on the resolved base URL', async () => {
    const provider = await providerOpenAIAudioSpeech.createProvider({ apiKey: 'sk-test' } as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(provider.speech('tts-1').baseURL).toBe('https://api.openai.com/v1/')

    // The app-shaped provider always normalised the trailing slash on the way through.
    const custom = await providerOpenAIAudioSpeech.createProvider({ apiKey: 'sk-test', baseUrl: 'https://tts.example.test/v1' } as any) as any
    expect(custom.speech('tts-1').baseURL).toBe('https://tts.example.test/v1/')
  })

  it('lists the thirteen catalogue voices', async () => {
    const voices = await providerOpenAIAudioSpeech.extraMethods!.listVoices!({} as any, {} as any)

    expect(voices).toHaveLength(13)
    expect(voices.map(voice => voice.id)).toEqual(expect.arrayContaining(['alloy', 'cedar']))
    expect(voices.find(voice => voice.id === 'ballad')?.compatibleModels).not.toContain('tts-1')
  })

  it('lists the four catalogue models', async () => {
    const models = await providerOpenAIAudioSpeech.extraMethods!.listModels!({} as any, {} as any)

    expect(models).toHaveLength(4)
    expect(models.map(model => model.id)).toEqual(expect.arrayContaining(['tts-1', 'gpt-4o-mini-tts-2025-12-15']))
  })

  it('declares that it accepts neither SSML nor pitch', () => {
    expect(providerOpenAIAudioSpeech.capabilities?.speech).toEqual({
      supportsSSML: false,
      supportsPitch: false,
    })
  })
})
