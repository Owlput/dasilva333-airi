import { defaultsFromFields } from '@proj-airi/inference-sdk/provider-form'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerAiriAudioServer } from './index'

const mockT = (key: string) => key

// The app derives `defaultOptions` the same way: the declared defaults, read from the
// field map.
function readConfigDefaults() {
  return defaultsFromFields(providerAiriAudioServer.fields!)
}

describe('providerAiriAudioServer', () => {
  it('derives the local server base URL from the config schema', () => {
    const defaults = readConfigDefaults()

    expect(defaults.baseUrl).toBe('http://127.0.0.1:8095/v1/')
    expect(defaults.apiKey).toBeUndefined()
    expect(defaults.speed).toBe(1)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('builds a speech provider pointed at the local server', async () => {
    const provider = await providerAiriAudioServer.createProvider({} as any) as any

    expect(typeof provider.speech).toBe('function')
    expect(provider.speech('omnivoice-tts').baseURL).toBe('http://127.0.0.1:8095/v1/')
  })

  it('offers the bundled model catalog and no voices while the server is unconfigured', async () => {
    const models = await providerAiriAudioServer.extraMethods!.listModels!({} as any, {} as any)
    const voices = await providerAiriAudioServer.extraMethods!.listVoices!({} as any, {} as any)

    expect(models).toHaveLength(5)
    expect(models.map(model => model.id)).toEqual(expect.arrayContaining(['omnivoice-tts', 'moss-tts']))
    expect(voices).toEqual([])
  })

  it('exposes the server expression tags through the generic speech capability hook', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'http://127.0.0.1:8095/v1/capabilities') {
        return new Response(JSON.stringify({
          speech: {
            supportsExpressionTags: true,
            expressionTags: [
              { tag: 'whisper', category: 'style', description: 'Soft whisper' },
              '[sigh]',
            ],
          },
        }), { status: 200 })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const capabilities = await providerAiriAudioServer.extraMethods!.getSpeechCapabilities!(
      { baseUrl: 'http://127.0.0.1:8095/v1/' },
      {} as any,
    )

    expect(capabilities).toEqual({
      supportsExpressionTags: true,
      expressionTags: [
        { tag: 'whisper', category: 'style', description: 'Soft whisper' },
        { tag: '[sigh]', category: 'other' },
      ],
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to the legacy capabilities endpoints and returns null when none answer', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/chatterbox/capabilities')) {
        return new Response(JSON.stringify({ tags: ['[giggle]'] }), { status: 200 })
      }
      return new Response(null, { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const capabilities = await providerAiriAudioServer.extraMethods!.getSpeechCapabilities!(
      { baseUrl: 'http://127.0.0.1:8095/v1/' },
      {} as any,
    )

    expect(capabilities?.expressionTags).toEqual([{ tag: '[giggle]', category: 'other' }])
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:8095/v1/capabilities',
      'http://127.0.0.1:8095/capabilities',
      'http://127.0.0.1:8095/chatterbox/capabilities',
    ])

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
    await expect(providerAiriAudioServer.extraMethods!.getSpeechCapabilities!(
      { baseUrl: 'http://127.0.0.1:8095/v1/' },
      {} as any,
    )).resolves.toBeNull()
  })

  it('rejects a base URL that is not absolute before probing anything', async () => {
    const validator = providerAiriAudioServer.validators!.validateConfig![0]({ t: mockT })

    const missing = await validator.validator({} as any, { t: mockT })
    expect(missing).toMatchObject({ valid: false, reason: 'Base URL is required' })

    const relative = await validator.validator({ baseUrl: 'not-a-url' } as any, { t: mockT })
    expect(relative).toMatchObject({ valid: false, reason: 'Base URL is invalid. It must be an absolute URL.' })
  })
})
