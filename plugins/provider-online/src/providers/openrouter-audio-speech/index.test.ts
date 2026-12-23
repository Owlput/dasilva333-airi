import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerOpenRouterAudioSpeech } from './index'

function sseStream(events: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const event of events)
        controller.enqueue(encoder.encode(event))
      controller.close()
    },
  })
}

// 'AQID' is base64 for the three bytes 0x01 0x02 0x03.
function audioDelta(data: string) {
  return `data: ${JSON.stringify({
    choices: [
      {
        delta: {
          audio: { data },
        },
      },
    ],
  })}\n\n`
}

describe('providerOpenRouterAudioSpeech', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks for a streamed audio completion and returns a playable WAV', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      sseStream([
        audioDelta('AQID'),
        'data: [DONE]\n\n',
      ]),
      {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      },
    ))
    vi.stubGlobal('fetch', fetchMock)

    const provider = await providerOpenRouterAudioSpeech.createProvider({ apiKey: 'or-key' } as any) as any

    const response = await provider.speech('openai/gpt-audio-mini').fetch('http://unused', {
      method: 'POST',
      body: JSON.stringify({ input: 'Hello world', voice: 'alloy' }),
    })

    const [requestUrl, requestInit] = fetchMock.mock.calls[0]
    expect(String(requestUrl)).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(requestInit.headers.Authorization).toBe('Bearer or-key')

    const sent = JSON.parse(requestInit.body)
    expect(sent).toMatchObject({
      model: 'openai/gpt-audio-mini',
      modalities: ['text', 'audio'],
      audio: { voice: 'alloy', format: 'pcm16' },
      stream: true,
    })
    expect(sent.messages[0].content).toContain('Hello world')

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('audio/wav')

    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(bytes.length).toBe(44 + 3)
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE')
    expect(new DataView(bytes.buffer).getUint32(24, true)).toBe(24_000)
    expect(Array.from(bytes.slice(44))).toEqual([1, 2, 3])
  })

  it('skips malformed SSE chunks instead of dropping the whole clip', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      sseStream([
        'data: not-json\n\n',
        audioDelta('AQID'),
      ]),
      { status: 200 },
    )))

    const provider = await providerOpenRouterAudioSpeech.createProvider({ apiKey: 'or-key' } as any) as any

    const response = await provider.speech('openai/gpt-audio-mini').fetch('http://unused', {
      method: 'POST',
      body: JSON.stringify({ input: 'Hello world' }),
    })

    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    expect(Array.from(new Uint8Array(await response.arrayBuffer()).slice(44))).toEqual([1, 2, 3])
  })
})
