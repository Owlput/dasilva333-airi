import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerSpeechNoop } from './index'

describe('providerSpeechNoop', () => {
  it('declares no config fields, so it has no defaults', () => {
    expect(defaultsFromFields(providerSpeechNoop.fields!)).toEqual({})
  })

  it('creates a provider whose speech surface has no engine behind it', async () => {
    const provider = await providerSpeechNoop.createProvider({}) as unknown as {
      speech: () => { baseURL?: string, model?: string }
    }
    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://speech-noop.invalid/v1/')
    expect(speech.model).toBe('noop')
  })

  it('lists neither models nor voices', async () => {
    expect(await providerSpeechNoop.extraMethods!.listModels!({}, {} as any)).toEqual([])
    expect(await providerSpeechNoop.extraMethods!.listVoices!({}, {} as any)).toEqual([])
  })
})
