import type { ProviderDefinition } from '../../types'

import { KOKORO_MODELS } from '@proj-airi/inference-kokoro/models'
import { describe, expect, it, vi } from 'vitest'

import { providerKokoroLocal } from './index'

const mockT = (key: string) => key

/**
 * The catalogue's own default derivation: parse each shape field with no input, so a
 * field becomes a default exactly when its schema declares one.
 */
function schemaDefaults(definition: ProviderDefinition): Record<string, unknown> {
  const schema = definition.createProviderConfig({ t: mockT }) as unknown as {
    shape: Record<string, { safeParse: (input: unknown) => { success: boolean, data?: unknown } }>
  }

  const defaults: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(schema.shape)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerKokoroLocal', () => {
  it('defaults to the WASM fallback quantization when the host has no WebGPU', () => {
    // Kokoro picks its default from the detected device; a node process has no
    // `navigator.gpu`, which is the same cold-cache answer a WebGPU-less browser gets.
    vi.stubGlobal('navigator', {})

    try {
      expect(schemaDefaults(providerKokoroLocal)).toEqual({ model: 'q4f16', voiceId: '' })
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('creates a provider whose speech surface names the engine', async () => {
    const provider = await providerKokoroLocal.createProvider({ model: 'q4f16' }) as unknown as {
      speech: () => { baseURL?: string, model?: string, fetch?: unknown }
    }
    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://kokoro-local/v1/')
    expect(speech.model).toBe('kokoro-82m')
    expect(typeof speech.fetch).toBe('function')
  })

  it('catalogues the quantizations this device can run, and the static voice list', async () => {
    vi.stubGlobal('navigator', {})

    try {
      const models = await providerKokoroLocal.extraMethods!.listModels!({}, {} as any)

      // No WebGPU here, so the WebGPU group is filtered out and the WASM group remains.
      expect(models.map(model => model.id)).toEqual(['q4', 'q4f16', 'q8', 'fp16', 'fp32'])
      expect(models.every(model => model.provider === 'kokoro-local')).toBe(true)
      expect(KOKORO_MODELS.length).toBeGreaterThan(models.length)
    }
    finally {
      vi.unstubAllGlobals()
    }

    const voices = await providerKokoroLocal.extraMethods!.listVoices!({}, {} as any)
    expect(voices).toHaveLength(28)
    expect(voices.some(voice => voice.id === 'af_heart')).toBe(true)
    expect(voices.every(voice => voice.provider === 'kokoro-local')).toBe(true)
  })

  it('rejects a model id the engine catalog does not know', async () => {
    const validator = providerKokoroLocal.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing.valid).toBe(false)
    expect(missing.reason).toBe('Please select a model from the dropdown menu')

    const unknown = await validator.validator({ model: 'not-a-model' } as any, { t: mockT })
    expect(unknown.valid).toBe(false)
    expect(unknown.reason).toContain('Invalid model')

    const present = await validator.validator({ model: 'q4f16' } as any, { t: mockT })
    expect(present.valid).toBe(true)
  })
})
