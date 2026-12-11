import { DEFAULT_LOCAL_VISION_MODEL, LOCAL_VISION_MODELS } from '@proj-airi/inference-sdk/constants'
import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { describe, expect, it, vi } from 'vitest'

import { providerBlipLocal } from './index'

function answerStream(text: string) {
  return (async function* () {
    yield { value: text, done: true as const }
  })()
}

// The engine spawns a WebGPU worker on first use; a unit test must never get near
// it. The stub answers one tagging pass so the provider's wiring can be checked.
vi.mock('@proj-airi/inference-transformers/blip/client', () => ({
  createLocalVisionProvider: () => ({
    state: 'ready',
    deviceLossCount: 0,
    terminate: () => {},
    activate: async () => ({ ok: true, value: {} }),
    invoke: () => answerStream('1girl, solo, smile'),
  }),
}))

const mockT = (key: string) => key

const defaults = defaultsFromFields(providerBlipLocal.fields!)

describe('providerBlipLocal', () => {
  it('declares the on-device tagger catalogue entry', () => {
    expect(providerBlipLocal.id).toBe('blip-local')
    expect(providerBlipLocal.tasks).toEqual(['vision', 'image-to-text'])
    expect(providerBlipLocal.requiresCredentials).toBe(false)
    expect(providerBlipLocal.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })

  it('defaults to the newest WD SwinV2 tagger', () => {
    expect(defaults).toEqual({ model: DEFAULT_LOCAL_VISION_MODEL })
  })

  it('creates a provider with the caption surface the settings pages drive', async () => {
    const provider = await providerBlipLocal.createProvider({}) as any

    expect(typeof provider.captionImage).toBe('function')
    expect(typeof provider.loadModel).toBe('function')
    expect(typeof provider.terminate).toBe('function')
  })

  it('tags an image through the engine stream', async () => {
    const provider = await providerBlipLocal.createProvider({}) as any

    await expect(provider.captionImage('data:image/png;base64,AAAA')).resolves.toBe('1girl, solo, smile')
  })

  it('publishes the WD tagger catalog', async () => {
    const models = await providerBlipLocal.extraMethods?.listModels?.({}, {} as any)

    expect(models).toHaveLength(LOCAL_VISION_MODELS.length)
    expect(models?.[0].id).toBe('SmilingWolf/wd-swinv2-tagger-v3')
    expect(models?.[2].id).toBe('SmilingWolf/wd-v1-4-swinv2-tagger-v2')
    expect(models?.[0].provider).toBe('blip-local')
  })
})
