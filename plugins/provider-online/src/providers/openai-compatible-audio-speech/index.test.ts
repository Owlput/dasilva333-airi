import { describe, expect, it } from 'vitest'

import { providerOpenAICompatibleAudioSpeech } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once `apiKey` is absent.
function readConfigDefaults() {
  const schema = providerOpenAICompatibleAudioSpeech.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerOpenAICompatibleAudioSpeech', () => {
  it('derives an empty endpoint and voices path, and no API key default', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('')
    expect(defaults.voicesPath).toBe('')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('builds a speech provider on the user-supplied endpoint', async () => {
    const provider = await providerOpenAICompatibleAudioSpeech.createProvider({
      apiKey: 'gateway-key',
      baseUrl: 'https://tts.example.test/v1',
    } as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(provider.speech('tts-1').baseURL).toBe('https://tts.example.test/v1/')
  })

  it('returns empty catalogues without a network call while unconfigured', async () => {
    const voices = await providerOpenAICompatibleAudioSpeech.extraMethods!.listVoices!({} as any, {} as any)
    const models = await providerOpenAICompatibleAudioSpeech.extraMethods!.listModels!({} as any, {} as any)

    expect(voices).toEqual([])
    expect(models).toEqual([])
  })

  it('declares that it accepts neither SSML nor pitch', () => {
    expect(providerOpenAICompatibleAudioSpeech.capabilities?.speech).toEqual({
      supportsSSML: false,
      supportsPitch: false,
    })
  })
})
