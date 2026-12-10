import type { z } from 'zod'

import { DEFAULT_WEB_RWKV_MODEL, WEB_RWKV_MODELS } from '@proj-airi/inference-sdk/constants'
import { describe, expect, it, vi } from 'vitest'

import { providerWebRwkv } from './index'

// The engine spawns a WebGPU worker on first use; a unit test must never get near
// it. Every assertion here is about the catalogue entry, not the model.
vi.mock('@proj-airi/inference-web-rwkv/web-rwkv/client', () => ({
  getWebRwkvProvider: () => {
    throw new Error('web-rwkv engine must not start in a unit test')
  },
  resolveWebRwkvQuantization: (_model: string, requested?: string) => requested ?? 'none',
}))

const mockT = (key: string) => key

const configSchema = providerWebRwkv.createProviderConfig({ t: mockT }) as z.ZodObject<z.ZodRawShape>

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

describe('providerWebRwkv', () => {
  it('declares the local RWKV catalogue entry', () => {
    expect(providerWebRwkv.id).toBe('web-rwkv')
    expect(providerWebRwkv.tasks).toEqual(['text-generation'])
    expect(providerWebRwkv.requiresCredentials).toBe(false)
    expect(providerWebRwkv.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })

  it('defaults the config to the smallest G1 checkpoint with G1 prefill off', () => {
    expect(derivedDefaults(configSchema)).toEqual({
      model: DEFAULT_WEB_RWKV_MODEL,
      vocab: '',
      enableG1Prefill: false,
      quantization: 'none',
    })
  })

  it('creates a chat provider without touching the engine', async () => {
    const provider = await providerWebRwkv.createProvider({}) as any

    expect(typeof provider.chat).toBe('function')
    expect(provider.chat('rwkv').baseURL).toBe('http://web-rwkv/v1/')
  })

  it('lists the curated checkpoints and a custom URL when the config names one', async () => {
    const curated = await providerWebRwkv.extraMethods?.listModels?.({}, {} as any)

    expect(curated).toHaveLength(WEB_RWKV_MODELS.length)
    expect(curated?.[0].id).toBe(DEFAULT_WEB_RWKV_MODEL)
    expect(curated?.[3].name).toBe('RWKV-7 G1 2.9B (ctx8192)')

    const custom = await providerWebRwkv.extraMethods?.listModels?.({ model: 'https://example.com/custom.safetensors' }, {} as any)

    expect(custom).toHaveLength(WEB_RWKV_MODELS.length + 1)
    expect(custom?.at(-1)).toMatchObject({
      id: 'https://example.com/custom.safetensors',
      name: 'RWKV (custom URL)',
    })
  })

  it('keeps the moved prompt helpers reachable from the engine barrel', async () => {
    const barrel = await import('./index')

    expect(typeof barrel.buildRwkvPrompt).toBe('function')
    expect(typeof barrel.createThinkPrefixStripper).toBe('function')
  })
})
