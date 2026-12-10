import type { ProviderDefinition } from '../../types'

import { describe, expect, it } from 'vitest'

import { providerSpeechNoop } from './index'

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

describe('providerSpeechNoop', () => {
  it('declares no config fields, so it has no defaults', () => {
    expect(schemaDefaults(providerSpeechNoop)).toEqual({})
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
