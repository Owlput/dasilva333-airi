import type { z } from 'zod'

import { describe, expect, it, vi } from 'vitest'

import { providerMoondreamLocal } from './index'

function answerStream(text: string) {
  return (async function* () {
    yield { value: text, done: true as const }
  })()
}

// The engine spawns a WebGPU worker on first use; a unit test must never get near
// it. The stub answers one caption so the provider's wiring can be checked.
vi.mock('@proj-airi/inference-transformers/moondream/client', () => ({
  getMoondreamProvider: () => ({
    state: 'ready',
    deviceLossCount: 0,
    terminate: () => {},
    activate: async () => ({ ok: true, value: {} }),
    invoke: () => answerStream('a cat on a windowsill'),
  }),
}))

const mockT = (key: string) => key

const configSchema = providerMoondreamLocal.createProviderConfig({ t: mockT }) as z.ZodObject<z.ZodRawShape>

/**
 * The config form is drawn from this schema, so the defaults it carries are the values
 * the form starts from. `safeParse(undefined)` reads them back without a form.
 */
function derivedDefaults(schema: z.ZodObject<z.ZodRawShape>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {}

  for (const [field, definition] of Object.entries(schema.shape)) {
    const result = (definition as any).safeParse(undefined)
    if (result.success)
      defaults[field] = result.data
  }

  return defaults
}

describe('providerMoondreamLocal', () => {
  it('declares the on-device VLM catalogue entry', () => {
    expect(providerMoondreamLocal.id).toBe('moondream-local')
    expect(providerMoondreamLocal.tasks).toEqual(['vision', 'image-to-text'])
    expect(providerMoondreamLocal.requiresCredentials).toBe(false)
    expect(providerMoondreamLocal.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })

  it('defaults to the Moondream2 repo this engine ships', () => {
    expect(derivedDefaults(configSchema)).toEqual({ model: 'Xenova/moondream2' })
  })

  it('creates a chat provider with the caption surface the settings pages drive', async () => {
    const provider = await providerMoondreamLocal.createProvider({}) as any

    expect(typeof provider.chat).toBe('function')
    expect(typeof provider.captionImage).toBe('function')
    expect(typeof provider.loadModel).toBe('function')
    expect(provider.chat('moondream').baseURL).toBe('http://moondream-local/v1/')
  })

  it('answers a caption through the engine stream', async () => {
    const provider = await providerMoondreamLocal.createProvider({}) as any

    await expect(provider.captionImage('data:image/png;base64,AAAA')).resolves.toBe('a cat on a windowsill')
  })

  it('publishes the one model it runs', async () => {
    const models = await providerMoondreamLocal.extraMethods?.listModels?.({}, {} as any)

    expect(models).toHaveLength(1)
    expect(models?.[0]).toMatchObject({
      id: 'Xenova/moondream2',
      provider: 'moondream-local',
      capabilities: ['vision'],
    })
  })
})
