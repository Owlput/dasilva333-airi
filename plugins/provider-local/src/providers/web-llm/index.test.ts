import type { z } from 'zod'

import { DEFAULT_WEB_LLM_MODEL, WEB_LLM_MODELS } from '@proj-airi/inference-sdk/constants'
import { detectWebGPU } from '@proj-airi/stage-shared/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { providerWebLlm } from './index'

// The engine spawns a WebGPU worker on first use; a unit test must never get near
// it. Every assertion here is about the catalogue entry, not the model.
vi.mock('@proj-airi/inference-web-llm/web-llm/client', () => ({
  getWebLlmProvider: () => {
    throw new Error('web-llm engine must not start in a unit test')
  },
}))

// No adapter is probed in CI. Pin the capability answer so the catalog is
// deterministic, and let one test flip it to exercise the FP32 fallback.
vi.mock('@proj-airi/stage-shared/webgpu', () => ({
  detectWebGPU: vi.fn(async () => ({ fp16Supported: true })),
  isWebGPUSupported: () => true,
}))

const mockT = (key: string) => key

const configSchema = providerWebLlm.createProviderConfig({ t: mockT }) as z.ZodObject<z.ZodRawShape>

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

describe('providerWebLlm', () => {
  it('declares the local WebLLM catalogue entry', () => {
    expect(providerWebLlm.id).toBe('web-llm')
    expect(providerWebLlm.tasks).toEqual(['text-generation'])
    expect(providerWebLlm.requiresCredentials).toBe(false)
    expect(providerWebLlm.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })

  it('defaults to the smallest curated model and leaves the custom repo empty', () => {
    expect(derivedDefaults(configSchema)).toEqual({
      model: DEFAULT_WEB_LLM_MODEL,
      modelUrl: '',
      modelLib: '',
      temperature: 0.7,
      topP: 0.9,
    })
  })

  it('creates a chat provider without touching the engine', async () => {
    const provider = await providerWebLlm.createProvider({}) as any

    expect(typeof provider.chat).toBe('function')
    expect(provider.chat('web-llm').baseURL).toBe('http://web-llm/v1/')
  })

  it('lists the curated FP16 catalog when the adapter reports shader-f16', async () => {
    const models = await providerWebLlm.extraMethods?.listModels?.({}, {} as any)

    expect(models).toHaveLength(WEB_LLM_MODELS.length)
    expect(models?.[0].id).toBe(DEFAULT_WEB_LLM_MODEL)
    expect(models?.[4].id).toBe('Qwen3.5-4B-q4f16_1-MLC')
  })

  it('drops the FP16 entries when the adapter cannot run shader-f16', async () => {
    vi.mocked(detectWebGPU).mockResolvedValueOnce({ fp16Supported: false } as any)

    const models = await providerWebLlm.extraMethods?.listModels?.({}, {} as any)

    expect(models).toHaveLength(WEB_LLM_MODELS.filter(m => !m.fp16).length)
    expect(models?.[0].id).toBe('Hermes-3-Llama-3.2-3B-q4f32_1-MLC')
  })

  it('offers a configured custom repo as its own entry', async () => {
    const models = await providerWebLlm.extraMethods?.listModels?.({ model: 'acme/custom-MLC', modelUrl: 'https://example.com/weights' }, {} as any)

    expect(models).toHaveLength(WEB_LLM_MODELS.length + 1)
    expect(models?.at(-1)).toMatchObject({
      id: 'acme/custom-MLC',
      name: 'acme/custom-MLC (custom)',
    })
  })
})
