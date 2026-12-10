import type { ProviderDefinition } from '../../types'

import { describe, expect, it } from 'vitest'

import { providerVirtualAudioStudio } from './index'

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

describe('providerVirtualAudioStudio', () => {
  it('declares no config fields, so it has no defaults', () => {
    expect(schemaDefaults(providerVirtualAudioStudio)).toEqual({})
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
