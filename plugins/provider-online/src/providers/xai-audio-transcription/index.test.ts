import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerXAIAudioTranscription } from './index'

/**
 * The config form is drawn from the declared field map, so the defaults it carries are
 * the values the form starts from.
 */
function derivedDefaults(): Record<string, unknown> {
  return defaultsFromFields(providerXAIAudioTranscription.fields!)
}

describe('providerXAIAudioTranscription', () => {
  it('defaults the base URL to the xAI API', () => {
    const defaults = derivedDefaults()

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
