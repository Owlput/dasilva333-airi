import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it } from 'vitest'

import { providerVirtualAudioStudio } from './index'

describe('providerVirtualAudioStudio', () => {
  it('declares no config fields, so it has no defaults', () => {
    expect(defaultsFromFields(providerVirtualAudioStudio.fields!)).toEqual({})
  })

  it('creates a provider whose speech surface names the virtual model', async () => {
    const provider = await providerVirtualAudioStudio.createProvider({}) as unknown as {
      speech: () => { baseURL?: string, model?: string }
    }
    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://virtual-audio-studio.invalid/v1/')
    expect(speech.model).toBe('virtual')
  })

  it('catalogues the single virtual engine model', async () => {
    const models = await providerVirtualAudioStudio.extraMethods!.listModels!({}, {} as any)

    expect(models).toHaveLength(1)
    expect(models[0].id).toBe('virtual')
    expect(models[0].provider).toBe('virtual-audio-studio')
  })

  it('answers no voices without a host-supplied virtual profile list', async () => {
    expect(await providerVirtualAudioStudio.extraMethods!.listVoices!({}, {} as any)).toEqual([])
  })
})
