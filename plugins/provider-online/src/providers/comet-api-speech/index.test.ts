import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerCometApiSpeech } from './index'

// The app derives `defaultOptions` the same way: the declared defaults, read from the
// field map.
function readConfigDefaults() {
  return defaultsFromFields(providerCometApiSpeech.fields!)
}

describe('providerCometApiSpeech', () => {
  it('derives the Comet API base URL and no API key default', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('https://api.cometapi.com/v1/')
    expect(defaults.apiKey).toBeUndefined()
  })

  it('merges the model and speech surfaces on the resolved base URL', async () => {
    const provider = await providerCometApiSpeech.createProvider({ apiKey: 'comet-key' } as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(typeof provider.model).toBe('function')
    expect(provider.speech('tts').baseURL).toBe('https://api.cometapi.com/v1/')
  })

  it('publishes no static catalogue of its own', () => {
    // The generic model-listing path in the app covers this gateway; the vendor itself
    // ships no fixed model or voice list.
    expect(providerCometApiSpeech.extraMethods?.listModels).toBeUndefined()
    expect(providerCometApiSpeech.extraMethods?.listVoices).toBeUndefined()
  })

  it('validates the model list check only when a key is present', () => {
    expect(providerCometApiSpeech.validationRequiredWhen?.({ apiKey: '' } as any)).toBe(false)
    expect(providerCometApiSpeech.validationRequiredWhen?.({ apiKey: 'comet-key' } as any)).toBe(true)
  })
})
