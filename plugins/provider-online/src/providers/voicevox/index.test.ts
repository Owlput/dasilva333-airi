import type { ProviderDefinition } from '../../types'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerVoicevox } from './index'

const mockT = (key: string) => key

/**
 * Mirrors how the app derives `defaultOptions` from a definition: parse every field
 * on its own, so a required credential does not hide the rest of the defaults.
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

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('providerVoicevox', () => {
  it('declares the VOICEVOX metadata', () => {
    expect(providerVoicevox.id).toBe('voicevox')
    expect(providerVoicevox.tasks).toEqual(['text-to-speech'])
    expect(providerVoicevox.requiresCredentials).toBe(false)
    expect(providerVoicevox.capabilities!.speech).toEqual({
      supportsSSML: false,
      supportsPitch: false,
    })
  })

  it('derives the documented config defaults', () => {
    const defaults = schemaDefaults(providerVoicevox)

    expect(defaults).toEqual({
      baseUrl: 'http://localhost:50021/',
      voiceSettings: { intonation: 1, pitch: 0, speed: 1, volume: 1 },
    })
  })

  it('labels the base URL field with the shared base-url copy', () => {
    const schema = providerVoicevox.createProviderConfig({ t: mockT }) as unknown as {
      shape: Record<string, { meta: () => Record<string, unknown> }>
    }
    const meta = schema.shape.baseUrl.meta()

    expect(meta.labelLocalized).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label')
    expect(meta.descriptionLocalized).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description')
    expect(meta.placeholderLocalized).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder')
  })

  it('returns the speech surface that answers through the engine', () => {
    const provider = providerVoicevox.createProvider({}) as {
      speech: () => { baseURL: string, fetch: unknown, model: string }
    }

    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://voicevox-family.invalid/v1/')
    expect(speech.model).toBe('default')
    expect(typeof speech.fetch).toBe('function')
  })

  it('rejects a synthesis request that carries no voice', async () => {
    const provider = providerVoicevox.createProvider({}) as unknown as {
      speech: () => { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> }
    }

    await expect(provider.speech().fetch('http://localhost:50021/', {
      body: JSON.stringify({ input: 'こんにちは' }),
    })).rejects.toThrow('No voice selected. Pick a character in the speech settings.')
  })

  it('lists the single engine model', async () => {
    const models = await providerVoicevox.extraMethods!.listModels!({}, {} as never)

    expect(models).toEqual([
      {
        id: 'default',
        name: 'VOICEVOX Engine',
        provider: 'voicevox',
        contextLength: 0,
        deprecated: false,
      },
    ])
  })

  it('maps engine speakers and styles to voices', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([
      {
        name: '四国めたん',
        speaker_uuid: 'uuid-1',
        styles: [{ id: 2, name: 'ノーマル' }, { id: 0, name: 'あまあま' }],
      },
    ]), { status: 200 })))

    const voices = await providerVoicevox.extraMethods!.listVoices!({}, {} as never)

    expect(voices).toEqual([
      { id: '2', name: '四国めたん / ノーマル', provider: 'voicevox', languages: [{ code: 'ja', title: 'Japanese' }] },
      { id: '0', name: '四国めたん / あまあま', provider: 'voicevox', languages: [{ code: 'ja', title: 'Japanese' }] },
    ])
  })

  it('reports an unreachable engine instead of throwing when listing voices', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')))

    await expect(providerVoicevox.extraMethods!.listVoices!({}, {} as never)).resolves.toEqual([])
  })

  it('passes the connectivity probe when the engine answers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('"0.14.4"', { status: 200 })))

    const validator = providerVoicevox.validators!.validateProvider![0]({ t: mockT })
    const result = await validator.validator({} as never, {} as never, undefined as never, { t: mockT })

    expect(result).toEqual({ errors: [], reason: '', reasonKey: '', valid: true })
  })

  it('explains how to start the engine when the probe fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')))

    const validator = providerVoicevox.validators!.validateProvider![0]({ t: mockT })
    const result = await validator.validator({} as never, {} as never, undefined as never, { t: mockT })

    expect(result.valid).toBe(false)
    expect(result.reason).toBe('Cannot reach VOICEVOX engine: connect ECONNREFUSED\nMake sure the engine is running on http://localhost:50021/.')
  })
})
