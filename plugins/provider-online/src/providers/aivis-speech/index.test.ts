import type { ProviderFormFields } from '@proj-airi/inference-sdk/provider-form'

import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerAivisSpeech } from './index'

const mockT = (key: string) => key

/**
 * The config form is drawn from the declared field map, so the defaults it carries are
 * the values the form starts from.
 */
function schemaDefaults(definition: { fields?: ProviderFormFields<any> }): Record<string, unknown> {
  return defaultsFromFields(definition.fields!)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('providerAivisSpeech', () => {
  it('declares the AivisSpeech metadata', () => {
    expect(providerAivisSpeech.id).toBe('aivis-speech')
    expect(providerAivisSpeech.tasks).toEqual(['text-to-speech'])
    expect(providerAivisSpeech.requiresCredentials).toBe(false)
    expect(providerAivisSpeech.capabilities!.speech).toEqual({
      supportsSSML: false,
      supportsPitch: false,
    })
  })

  it('derives the documented config defaults', () => {
    const defaults = schemaDefaults(providerAivisSpeech)

    expect(defaults).toEqual({
      baseUrl: 'http://localhost:10101/',
      intonation: 1,
      pitch: 0,
      speed: 1,
      volume: 1,
    })
  })

  it('labels the base URL field with the shared base-url copy', () => {
    const spec = providerAivisSpeech.fields!.baseUrl

    expect(spec.labelKey).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.label')
    expect(spec.descriptionKey).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.description')
    expect(spec.placeholderKey).toBe('settings.pages.providers.catalog.edit.config.common.fields.field.base-url.placeholder')
  })

  it('returns the speech surface that answers through the VOICEVOX engine', () => {
    const provider = providerAivisSpeech.createProvider({}) as {
      speech: () => { baseURL: string, fetch: unknown, model: string }
    }

    const speech = provider.speech()

    expect(speech.baseURL).toBe('http://voicevox-family.invalid/v1/')
    expect(speech.model).toBe('default')
    expect(typeof speech.fetch).toBe('function')
  })

  it('lists the single engine model', async () => {
    const models = await providerAivisSpeech.extraMethods!.listModels!({}, {} as never)

    expect(models).toEqual([
      {
        id: 'default',
        name: 'AivisSpeech Engine',
        provider: 'aivis-speech',
        contextLength: 0,
        deprecated: false,
      },
    ])
  })

  it('maps engine speakers and styles to voices', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify([
      {
        name: 'AivisSpeech まお',
        speaker_uuid: 'uuid-1',
        styles: [
          { id: 888753760, name: 'ノーマル' },
        ],
      },
    ]), { status: 200 })))

    const voices = await providerAivisSpeech.extraMethods!.listVoices!({}, {} as never)

    expect(voices).toEqual([
      {
        id: '888753760',
        name: 'AivisSpeech まお / ノーマル',
        provider: 'aivis-speech',
        languages: [
          { code: 'ja', title: 'Japanese' },
        ],
      },
    ])
  })

  it('reports an unreachable engine instead of throwing when listing voices', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')))

    await expect(providerAivisSpeech.extraMethods!.listVoices!({}, {} as never)).resolves.toEqual([])
  })

  it('explains how to start the engine when the probe fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')))

    const validator = providerAivisSpeech.validators!.validateProvider![0]({ t: mockT })
    const result = await validator.validator({} as never, {} as never, undefined as never, { t: mockT })

    expect(result.valid).toBe(false)
    expect(result.reason).toBe('Cannot reach AivisSpeech engine: connect ECONNREFUSED\nMake sure the engine is running on http://localhost:10101/.')
  })
})
