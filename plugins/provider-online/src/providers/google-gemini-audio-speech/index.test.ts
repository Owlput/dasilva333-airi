import { afterEach, describe, expect, it, vi } from 'vitest'

import { configureProviderOnline } from '../../runtime'
import { providerGoogleGeminiAudioSpeech } from './index'

const mockT = (key: string) => key

describe('providerGoogleGeminiAudioSpeech', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    // The runtime hooks are process-wide, so each test leaves the seam as it found it.
    configureProviderOnline({
      sharedCredential: () => undefined,
    })
  })

  it('lists the Gemini TTS models', async () => {
    const models = await providerGoogleGeminiAudioSpeech.extraMethods!.listModels!({}, {} as any)
    expect(models.map(model => model.id)).toContain('gemini-2.5-flash-preview-tts')
  })

  it('lists the 30 prebuilt voices', async () => {
    const voices = await providerGoogleGeminiAudioSpeech.extraMethods!.listVoices!({}, {} as any)
    expect(voices).toHaveLength(30)
    for (const id of ['Kore', 'Zephyr', 'Puck'])
      expect(voices.some(voice => voice.id === id)).toBe(true)
  })

  it('reports a missing key as invalid when no chat key is available either', async () => {
    const validator = providerGoogleGeminiAudioSpeech.validators!.validateConfig![0]({ t: mockT })
    const result = await validator.validator({} as any, { t: mockT })

    expect(result.valid).toBe(false)
    expect(result.reason).toBe('API Key is required (or configure Google Gemini chat provider).')
  })

  it('accepts a dedicated key', async () => {
    const validator = providerGoogleGeminiAudioSpeech.validators!.validateConfig![0]({ t: mockT })
    const result = await validator.validator({ apiKey: 'gemini-speech-key' } as any, { t: mockT })
    expect(result.valid).toBe(true)
  })

  it('inherits the chat provider key through the runtime seam and synthesises with it', async () => {
    configureProviderOnline({
      sharedCredential: async providerId => providerId === 'google-generative-ai'
        ? 'shared-gemini-key'
        : undefined,
    })

    const validator = providerGoogleGeminiAudioSpeech.validators!.validateConfig![0]({ t: mockT })
    expect(await validator.validator({ apiKey: '' } as any, { t: mockT })).toMatchObject({ valid: true, reason: '' })

    // 'AAAA' is four base64 bytes of PCM, enough to prove the WAV wrap.
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: { data: 'AAAA' },
              },
            ],
          },
        },
      ],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const provider = await providerGoogleGeminiAudioSpeech.createProvider({ apiKey: '' } as any) as any
    const response = await provider.speech('gemini-2.5-flash-preview-tts').fetch('http://unused', {
      method: 'POST',
      body: JSON.stringify({ input: 'Hello world', voice: 'Kore' }),
    })

    expect(fetchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-goog-api-key': 'shared-gemini-key' }),
      }),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('audio/wav')

    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF')
    expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(24_000)
    expect(bytes.length).toBe(44 + 3)
  })

  it('prefers the dedicated key over the inherited one', async () => {
    configureProviderOnline({
      sharedCredential: async () => 'shared-gemini-key',
    })
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: { data: 'AAAA' },
              },
            ],
          },
        },
      ],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const provider = await providerGoogleGeminiAudioSpeech.createProvider({ apiKey: 'dedicated-key' } as any) as any
    await provider.speech('gemini-2.5-flash-preview-tts').fetch('http://unused', {
      method: 'POST',
      body: JSON.stringify({ input: 'Hello world' }),
    })

    expect(fetchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-goog-api-key': 'dedicated-key' }),
      }),
    )
  })
})
