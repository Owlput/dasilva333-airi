import type { ProviderDefinition } from '../../types'

import { describe, expect, it } from 'vitest'

import { providerPocketTtsLocal } from './index'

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

describe('providerPocketTtsLocal', () => {
  it('defaults to the English bundle and the engine defaults', () => {
    expect(schemaDefaults(providerPocketTtsLocal)).toEqual({
      model: 'english_2026-04',
      language: 'english',
      voiceId: '',
      cpuThreads: 4,
    })
  })

  it('creates a provider with a speech fetch surface', async () => {
    const provider = await providerPocketTtsLocal.createProvider({
      model: 'english_2026-04',
      language: 'english',
      voiceId: '',
      cpuThreads: 4,
    }) as unknown as {
      speech: () => { baseURL?: string, model?: string, fetch?: unknown }
    }
    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://pocket-tts-local/v1/')
    expect(speech.model).toBe('english_2026-04')
    expect(typeof speech.fetch).toBe('function')
  })

  it('catalogues the six language bundles', async () => {
    const models = await providerPocketTtsLocal.extraMethods!.listModels!({}, {} as any)

    expect(models).toHaveLength(6)
    expect(models.map(model => model.id)).toEqual([
      'english_2026-04',
      'french_24l',
      'spanish_24l',
      'german_24l',
      'portuguese_24l',
      'italian_24l',
    ])
    expect(models.every(model => model.provider === 'pocket-tts-local')).toBe(true)
  })

  it('lists the starter voices plus the presets of the configured language', async () => {
    const voices = await providerPocketTtsLocal.extraMethods!.listVoices!({ language: 'english' } as any, {} as any)
    const ids = voices.map(voice => voice.id)

    // 18 bundled starter clips + the 22 English-bundle presets. Cloned profiles live in
    // IndexedDB and contribute nothing in a bare test process.
    expect(voices).toHaveLength(40)
    expect(ids).toContain('airi_relu')
    expect(ids).toContain('alba')
    expect(ids).toContain('vera')
    expect(ids).not.toContain('giovanni')
    expect(voices.every(voice => voice.provider === 'pocket-tts-local')).toBe(true)
  })

  it('filters the presets to the requested language bundle', async () => {
    const voices = await providerPocketTtsLocal.extraMethods!.listVoices!({ language: 'italian' } as any, {} as any)
    const ids = voices.map(voice => voice.id)

    expect(voices).toHaveLength(25)
    expect(ids).toContain('giovanni')
  })
})
