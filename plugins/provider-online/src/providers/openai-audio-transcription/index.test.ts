import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerOpenAIAudioTranscription } from './index'

/**
 * The config form is drawn from the declared field map, so the defaults it carries are
 * the values the form starts from.
 */
function derivedDefaults(): Record<string, unknown> {
  return defaultsFromFields(providerOpenAIAudioTranscription.fields!)
}

describe('providerOpenAIAudioTranscription', () => {
  it('defaults the base URL to the OpenAI API and leaves the key empty', () => {
    const defaults = derivedDefaults()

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
