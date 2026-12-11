import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerXaiAudioSpeech } from './index'

// The app derives `defaultOptions` the same way: the declared defaults, read from the
// field map.
function readConfigDefaults() {
  return defaultsFromFields(providerXaiAudioSpeech.fields!)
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
