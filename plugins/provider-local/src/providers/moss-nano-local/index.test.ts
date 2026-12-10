import type { ProviderDefinition } from '../../types'

import { describe, expect, it } from 'vitest'

import { providerMossNanoLocal } from './index'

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

describe('providerMossNanoLocal', () => {
  it('defaults to the nano checkpoint and the engine defaults', () => {
    expect(schemaDefaults(providerMossNanoLocal)).toEqual({
      model: 'moss-tts-nano-100m',
      voiceId: '',
      cpuThreads: 4,
      attentionBackend: 'sdpa',
      samplingMode: 'fixed',
      voiceCloneMaxTokens: 75,
    })
  })

  it('creates a provider with a speech fetch surface', async () => {
    const provider = await providerMossNanoLocal.createProvider({
      model: 'moss-tts-nano-100m',
      voiceId: '',
      cpuThreads: 4,
      attentionBackend: 'sdpa',
      samplingMode: 'fixed',
      voiceCloneMaxTokens: 75,
    }) as unknown as {
      speech: () => { baseURL?: string, model?: string, fetch?: unknown }
    }
    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://moss-nano-local/v1/')
    expect(speech.model).toBe('moss-tts-nano-100m')
    expect(typeof speech.fetch).toBe('function')
  })

  it('catalogues the one nano model', async () => {
    const models = await providerMossNanoLocal.extraMethods!.listModels!({}, {} as any)

    expect(models).toHaveLength(1)
    expect(models[0].id).toBe('moss-tts-nano-100m')
    expect(models[0].provider).toBe('moss-nano-local')
  })

  it('lists the bundled starter voices and the engine built-ins', async () => {
    const voices = await providerMossNanoLocal.extraMethods!.listVoices!({}, {} as any)
    const ids = voices.map(voice => voice.id)

    // 18 bundled starter clips + the two voices the engine builds in. Cloned profiles
    // live in IndexedDB and contribute nothing in a bare test process.
    expect(voices).toHaveLength(20)
    expect(ids).toContain('airi_relu')
    expect(ids).toContain('Trump')
    expect(ids).toContain('LJS')
    expect(voices.every(voice => voice.provider === 'moss-nano-local')).toBe(true)
  })
})
