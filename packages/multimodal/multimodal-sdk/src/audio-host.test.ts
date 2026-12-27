import type {
  AudioHostBackend,
  AudioHostExchange,
  AudioHostOwnedSession,
  AudioHostServiceOptions,
  AudioHostStartResult,
} from './audio-host'
import type { SpeechAnalysisFrame } from './speech'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  AUDIO_HOST_SDK_IDENTITY,
  audioHostDeclarationSupports,
  createAudioHostClient,
  createAudioHostSdkDefinition,
  createAudioHostService,
  PLAYBACK_SPEECH_AUDIO_HOST_DECLARATION,
} from './audio-host'

function createBackend(): {
  backend: AudioHostBackend
  closes: ReturnType<typeof vi.fn>[]
  requests: Array<{ sourceClass: string, analysisKind: string }>
} {
  const closes: ReturnType<typeof vi.fn>[] = []
  const requests: Array<{ sourceClass: string, analysisKind: string }> = []
  const backend: AudioHostBackend = {
    async start(request) {
      requests.push({ ...request })
      const close = vi.fn(async () => {})
      closes.push(close)
      const session: AudioHostOwnedSession = { close }
      return { outcome: 'started', session }
    },
  }
  return { backend, closes, requests }
}

function exchangeFor(service: ReturnType<typeof createAudioHostService>): AudioHostExchange {
  return async (bytes) => {
    return { outcome: 'message', message: await service.receive(bytes) }
  }
}

function createHost(options: Partial<AudioHostServiceOptions> = {}, renewIntervalMs?: number) {
  const fake = createBackend()
  const service = createAudioHostService({ backend: fake.backend, leaseDurationMs: 1000, ...options })
  const client = createAudioHostClient({
    exchange: exchangeFor(service),
    ...(renewIntervalMs === undefined ? {} : { renewIntervalMs }),
  })
  return { ...fake, service, client }
}

describe('audio-host negotiation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('accepts locally and renews the request-created session', async () => {
    vi.useFakeTimers()
    const { service, client, requests, closes } = createHost({}, 300)

    const result = await client.request({ sourceClass: 'playback', analysisKind: 'speech' })
    expect(result.outcome).toBe('accepted')
    if (result.outcome !== 'accepted')
      return

    expect(requests).toEqual([{ sourceClass: 'playback', analysisKind: 'speech' }])
    expect(result.session.generation).toBe(1)
    const ended = vi.fn()
    result.session.subscribeEnd(ended)

    await vi.advanceTimersByTimeAsync(900)
    expect(closes[0]).not.toHaveBeenCalled()
    expect(ended).not.toHaveBeenCalled()

    await result.session.release()
    await service.dispose()
    expect(closes[0]).toHaveBeenCalledOnce()
    expect(ended).toHaveBeenCalledWith('released')
  })

  it('returns a refusal without starting a session', async () => {
    const backend: AudioHostBackend = {
      start: vi.fn(async () => ({ outcome: 'refused' as const, reason: 'declined' as const })),
    }
    const service = createAudioHostService({ backend })
    const client = createAudioHostClient({ exchange: exchangeFor(service) })

    await expect(client.request({ sourceClass: 'playback', analysisKind: 'speech' })).resolves.toEqual({
      outcome: 'refused',
      reason: 'declined',
    })
  })

  it('stops a session when its lease expires and tells the consumer on its next renewal', async () => {
    vi.useFakeTimers()
    const { service, client, closes } = createHost({}, 10_000)
    const result = await client.request({ sourceClass: 'playback', analysisKind: 'speech' })
    expect(result.outcome).toBe('accepted')
    if (result.outcome !== 'accepted')
      return

    const ended = vi.fn()
    result.session.subscribeEnd(ended)
    await vi.advanceTimersByTimeAsync(1000)
    expect(closes[0]).toHaveBeenCalledOnce()
    expect(ended).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(9000)
    expect(ended).toHaveBeenCalledWith('unknown')
    await service.dispose()
  })

  it('disposes every active session when the host SDK stops', async () => {
    const { service, client, closes } = createHost()
    const result = await client.request({ sourceClass: 'playback', analysisKind: 'speech' })
    expect(result.outcome).toBe('accepted')

    await service.dispose()
    expect(closes[0]).toHaveBeenCalledOnce()
    if (result.outcome === 'accepted')
      await result.session.release()
  })

  it('pulls latest-wins derived frames through the grant without mixing sessions', async () => {
    const publishers = new Map<number, (frame: SpeechAnalysisFrame) => void>()
    const backend: AudioHostBackend = {
      async start(_request, context) {
        publishers.set(context.generation, context.publishFrame)
        return { outcome: 'started', session: { close: vi.fn(async () => {}) } }
      },
    }
    const service = createAudioHostService({ backend })
    const clientA = createAudioHostClient({ exchange: exchangeFor(service), renewIntervalMs: 1_000_000 })
    const clientB = createAudioHostClient({ exchange: exchangeFor(service), renewIntervalMs: 1_000_000 })
    const resultA = await clientA.request({ sourceClass: 'playback', analysisKind: 'speech' })
    const resultB = await clientB.request({ sourceClass: 'playback', analysisKind: 'speech' })
    if (resultA.outcome !== 'accepted' || resultB.outcome !== 'accepted')
      throw new Error('Both host sessions should be accepted.')

    const publishA = publishers.get(resultA.session.generation)!
    const first = { at: 1, rms: 0.1 }
    const second = { at: 2, rms: 0.2 }
    const third = { at: 3, rms: 0.3 }
    publishA(first)
    publishA(second)

    const framesA: SpeechAnalysisFrame[] = []
    const framesB: SpeechAnalysisFrame[] = []
    resultA.session.subscribeFrames(frame => framesA.push(frame))
    resultB.session.subscribeFrames(frame => framesB.push(frame))

    await vi.waitFor(() => {
      expect(framesA).toEqual([second])
    })
    expect(framesB).toEqual([])

    publishA(third)
    await vi.waitFor(() => {
      expect(framesA.at(-1)).toEqual(third)
    })
    expect(framesB).toEqual([])

    await resultA.session.release()
    await resultB.session.release()
    await service.dispose()
  })

  it('keeps one request in flight per client instead of starting a second session', async () => {
    let releaseStart!: () => void
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve
    })
    const close = vi.fn(async () => {})
    const backend: AudioHostBackend = {
      async start() {
        await startGate
        return { outcome: 'started', session: { close } }
      },
    }
    const service = createAudioHostService({ backend })
    const client = createAudioHostClient({ exchange: exchangeFor(service) })

    const first = client.request({ sourceClass: 'playback', analysisKind: 'speech' })
    await expect(client.request({ sourceClass: 'playback', analysisKind: 'speech' })).resolves.toEqual({
      outcome: 'failed',
      reason: 'This audio-host client already has a request in flight.',
    })

    releaseStart()
    const result = await first
    expect(result.outcome).toBe('accepted')
    if (result.outcome === 'accepted')
      await result.session.release()
    await service.dispose()
  })

  it('reports malformed and unsupported requests without calling the backend', async () => {
    const start = vi.fn(async (): Promise<AudioHostStartResult> => ({ outcome: 'refused', reason: 'declined' }))
    const backend: AudioHostBackend = { start }
    const service = createAudioHostService({ backend, leaseDurationMs: 100 })
    const invalid = JSON.parse(new TextDecoder().decode(await service.receive(new TextEncoder().encode('not-json'))))
    expect(invalid).toMatchObject({ kind: 'invalid' })

    const unsupported = JSON.parse(new TextDecoder().decode(await service.receive(new TextEncoder().encode(JSON.stringify({
      kind: 'request',
      protocolVersion: 99,
      requestId: 'r1',
      sourceClass: 'playback',
      analysisKind: 'speech',
    })))))
    expect(unsupported).toMatchObject({ kind: 'refused', requestId: 'r1', reason: 'unsupported' })
    expect(start).not.toHaveBeenCalled()
  })

  it('exposes the host as an opaque SDK declaration without any audio payload', async () => {
    const { backend, closes } = createHost()
    const definition = createAudioHostSdkDefinition({ backend })
    expect(definition.identity).toBe(AUDIO_HOST_SDK_IDENTITY)
    expect(definition.declaration).toEqual(PLAYBACK_SPEECH_AUDIO_HOST_DECLARATION)
    expect(audioHostDeclarationSupports(definition.declaration, { sourceClass: 'playback', analysisKind: 'speech' })).toBe(true)
    expect(audioHostDeclarationSupports({ protocolVersion: 2 }, { sourceClass: 'playback', analysisKind: 'speech' })).toBe(false)

    const runtime = definition.start()
    const client = createAudioHostClient({
      exchange: async bytes => ({ outcome: 'message', message: await runtime.receive(bytes) }),
    })
    const result = await client.request({ sourceClass: 'playback', analysisKind: 'speech' })
    expect(result.outcome).toBe('accepted')
    await runtime.stop()
    expect(closes[0]).toHaveBeenCalledOnce()
  })
})
