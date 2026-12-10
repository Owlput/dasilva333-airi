import { afterEach, describe, expect, it, vi } from 'vitest'

import { createWebSpeechAPIProvider, providerBrowserWebSpeechAPI, streamWebSpeechAPITranscription } from './index'

const mockT = (key: string) => key

// Mirrors how the app derives `defaultOptions`: parse each field on its own, because
// whole-object parsing fails once a field has no default.
function readConfigDefaults() {
  const schema = providerBrowserWebSpeechAPI.createProviderConfig({ t: mockT }) as any
  const defaults: Record<string, unknown> = {}

  for (const [key, field] of Object.entries(schema.shape as Record<string, any>)) {
    const parsed = field.safeParse(undefined)
    if (parsed.success)
      defaults[key] = parsed.data
  }

  return defaults
}

/** A recognition stub that is never started: the provider only needs the constructor. */
class FakeSpeechRecognition {}

describe('providerBrowserWebSpeechAPI', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('derives the recognition options from the config schema', () => {
    const defaults = readConfigDefaults()

    expect(defaults).toEqual({
      language: 'en-US',
      continuous: true,
      interimResults: true,
      maxAlternatives: 1,
    })
  })

  it('builds a transcription provider once the realm exposes SpeechRecognition', async () => {
    vi.stubGlobal('window', { SpeechRecognition: FakeSpeechRecognition })

    const provider = await providerBrowserWebSpeechAPI.createProvider({} as any) as any

    expect(typeof provider.transcription).toBe('function')

    const instance = provider.transcription('web-speech-api')
    expect(instance.baseURL).toBe('about:blank')
    expect(instance.model).toBe('web-speech-api')
    expect(typeof instance.fetch).toBe('function')
  })

  it('is unavailable in Node, where there is no recognition implementation', async () => {
    expect(await providerBrowserWebSpeechAPI.isAvailableBy!()).toBe(false)
  })

  it('refuses to build a provider outside a browser realm', () => {
    expect(() => createWebSpeechAPIProvider()).toThrow('Web Speech API is not available in this environment.')
  })

  it('lists the single browser-native model', async () => {
    const models = await providerBrowserWebSpeechAPI.extraMethods!.listModels!({}, {} as any)

    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({
      id: 'web-speech-api',
      provider: 'browser-web-speech-api',
      contextLength: 0,
      deprecated: false,
    })
  })

  it('reports the missing recognition implementation as the only config error', async () => {
    const validator = providerBrowserWebSpeechAPI.validators!.validateConfig![0]({ t: mockT })
    const result = await validator.validator({} as any, { t: mockT })

    expect(result.valid).toBe(false)
    expect(result.reason).toBe('Web Speech API is not available in this environment.')
  })

  it('accepts the config once the realm exposes SpeechRecognition', async () => {
    vi.stubGlobal('window', { SpeechRecognition: FakeSpeechRecognition })

    const validator = providerBrowserWebSpeechAPI.validators!.validateConfig![0]({ t: mockT })
    const result = await validator.validator({} as any, { t: mockT })

    expect(result).toMatchObject({ valid: true, reason: '' })
  })

  it('rejects the streaming path instead of raising a toast when unavailable', async () => {
    const result = streamWebSpeechAPITranscription({} as MediaStream)

    await expect(result.text).rejects.toThrow('Web Speech API is not available in this environment.')
    await expect(result.textStream.getReader().read()).rejects.toThrow('Web Speech API is not available in this environment.')
    await expect(result.fullStream.getReader().read()).rejects.toThrow('Web Speech API is not available in this environment.')
  })

  it('declares streaming input and output, and no buffered generation', () => {
    expect(providerBrowserWebSpeechAPI.capabilities?.transcription).toEqual({
      protocol: 'websocket',
      generateOutput: false,
      streamOutput: true,
      streamInput: true,
    })
  })

  it('keeps the catalogue metadata the app derives the transcription category from', () => {
    expect(providerBrowserWebSpeechAPI.id).toBe('browser-web-speech-api')
    expect(providerBrowserWebSpeechAPI.tasks).toEqual(['speech-to-text', 'automatic-speech-recognition', 'asr', 'stt', 'streaming-transcription'])
    expect(providerBrowserWebSpeechAPI.requiresCredentials).toBe(false)
    expect(providerBrowserWebSpeechAPI.nameLocalize({ t: mockT })).toBe('settings.pages.providers.provider.browser-web-speech-api.title')
    expect(providerBrowserWebSpeechAPI.descriptionLocalize({ t: mockT })).toBe('settings.pages.providers.provider.browser-web-speech-api.description')
    expect(providerBrowserWebSpeechAPI.business?.({ t: mockT })).toMatchObject({
      pricing: 'free',
      deployment: 'local',
      beginnerRecommended: true,
    })
  })
})
