import { DEFAULT_WHISPER_MODEL, WHISPER_MODELS } from '@proj-airi/inference-sdk/constants'
import { describe, expect, it } from 'vitest'

import { providerWhisperLocal } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once a field has no default.
function readConfigDefaults() {
  const schema = providerWhisperLocal.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

describe('providerWhisperLocal', () => {
  it('derives the default model and language from the config schema', () => {
    const defaults = readConfigDefaults()

    expect(defaults.model).toBe(DEFAULT_WHISPER_MODEL)
    expect(defaults.language).toBe('en')
  })

  it('builds a transcription provider on the OpenAI transcription surface', async () => {
    const provider = await providerWhisperLocal.createProvider({} as any) as any

    expect(typeof provider.transcription).toBe('function')

    // The client intercepts the multipart request and answers it from the renderer,
    // so no worker and no network is touched here.
    const instance = provider.transcription(DEFAULT_WHISPER_MODEL)
    expect(instance.baseURL).toBe('http://whisper-local/v1/')
    expect(instance.model).toBe(DEFAULT_WHISPER_MODEL)
    expect(typeof instance.fetch).toBe('function')
  })

  it('offers the engine download hook without booting the worker', () => {
    expect(typeof providerWhisperLocal.extraMethods!.loadModel).toBe('function')
  })

  it('keeps the model catalogue in sync with the engine constants', async () => {
    const models = await providerWhisperLocal.extraMethods!.listModels!({}, {} as any)

    expect(models.map(model => model.id)).toEqual(WHISPER_MODELS.map(model => model.id))
    expect(models.every(model => model.provider === 'whisper-local')).toBe(true)
    expect(models[0]).toMatchObject({ id: 'onnx-community/whisper-tiny' })
  })

  it('reports no voices, because transcription is speaker-agnostic', async () => {
    await expect(providerWhisperLocal.extraMethods!.listVoices!({}, {} as any)).resolves.toEqual([])
  })

  it('declares buffered http transcription and no streaming', () => {
    expect(providerWhisperLocal.capabilities?.transcription).toEqual({
      protocol: 'http',
      generateOutput: true,
      streamOutput: false,
      streamInput: false,
    })
  })

  it('keeps the catalogue metadata the app derives the transcription category from', () => {
    expect(providerWhisperLocal.id).toBe('whisper-local')
    expect(providerWhisperLocal.tasks).toEqual(['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt'])
    expect(providerWhisperLocal.requiresCredentials).toBe(false)
    expect(providerWhisperLocal.nameLocalize({ t: mockT })).toBe('settings.pages.providers.provider.whisper-local.title')
    expect(providerWhisperLocal.descriptionLocalize({ t: mockT })).toBe('settings.pages.providers.provider.whisper-local.description')
    expect(providerWhisperLocal.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })
})
