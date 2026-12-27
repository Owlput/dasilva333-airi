import type { SpeechAnalysisFrame } from '@proj-airi/multimodal-sdk'

import { createAudioHostClient, registerSpeechAnalysisRuntime } from '@proj-airi/multimodal-sdk'
import { createInMemoryPlatformNetwork, createPlatformInstance } from '@proj-airi/platform'
import { registerPlaybackAudioHost } from '@proj-airi/stage-ui/libs/playback-audio-host'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { getRendererPlatformHost } from '../platform-host'
import { createRendererAudioHostSdkDefinition } from './definition'
import { requestPlaybackSpeechAnalysis } from './request'

vi.mock('../platform-host', () => ({
  getRendererPlatformHost: vi.fn(),
}))

const cleanups: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse())
    await cleanup()
  vi.mocked(getRendererPlatformHost).mockReset()
})

describe('desktop audio-host platform', () => {
  it('routes a consumer request through a caller-scoped grant and keeps the analyzer in the host window', async () => {
    const close = vi.fn(async () => {})
    const connectSource = vi.fn()
    cleanups.push(registerSpeechAnalysisRuntime({
      async create() {
        return {
          connectSource,
          subscribe: () => () => {},
          close,
        }
      },
    }))
    const source = {} as AudioNode
    cleanups.push(registerPlaybackAudioHost({
      audioContext: {} as AudioContext,
      currentSources: () => [source],
    }))

    const network = createInMemoryPlatformNetwork()
    const host = createPlatformInstance({
      platformId: 'airi-audio-host-test',
      instanceId: 'renderer-main',
      role: 'master',
      transport: network.bind('renderer-main'),
      sdks: [createRendererAudioHostSdkDefinition()],
    })
    const consumer = createPlatformInstance({
      platformId: 'airi-audio-host-test',
      instanceId: 'renderer-consumer',
      role: 'slave',
      masterInstanceId: 'renderer-main',
      transport: network.bind('renderer-consumer'),
    })
    await host.start()
    await consumer.start()

    const enumeration = await consumer.enumerate()
    const entry = enumeration.sdks.find(candidate => candidate.identity === 'multimodal.audio-host')
    expect(entry).toMatchObject({
      platformInstanceId: 'renderer-main',
      state: 'Active',
      declaration: {
        protocolVersion: 1,
        sourceClasses: ['playback'],
        analysisKinds: ['speech'],
      },
    })

    const communication = await consumer.requestCommunication({
      platformInstanceId: 'renderer-main',
      sdkIdentity: 'multimodal.audio-host',
    })
    expect(communication.outcome).toBe('granted')
    if (communication.outcome !== 'granted')
      return

    const client = createAudioHostClient({ exchange: bytes => communication.grant.exchange(bytes) })
    const result = await client.request({ sourceClass: 'playback', analysisKind: 'speech' })
    expect(result.outcome).toBe('accepted')
    expect(connectSource).toHaveBeenCalledWith(source)
    expect(close).not.toHaveBeenCalled()

    if (result.outcome === 'accepted')
      await result.session.release()
    expect(close).toHaveBeenCalledOnce()
    await communication.grant.withdraw()
    await host.stop()
    await consumer.stop()
  })

  it('lets a consumer helper ask the playback host, observe the session and release it', async () => {
    const close = vi.fn(async () => {})
    let emitFrame: ((frame: SpeechAnalysisFrame) => void) | undefined
    cleanups.push(registerSpeechAnalysisRuntime({
      async create() {
        return {
          connectSource: () => {},
          subscribe(handler) {
            emitFrame = handler
            return () => {
              emitFrame = undefined
            }
          },
          close,
        }
      },
    }))
    cleanups.push(registerPlaybackAudioHost({
      audioContext: {} as AudioContext,
      currentSources: () => [],
    }))

    const network = createInMemoryPlatformNetwork()
    const host = createPlatformInstance({
      platformId: 'airi-audio-host-consumer-test',
      instanceId: 'renderer-main',
      role: 'master',
      transport: network.bind('renderer-main'),
      sdks: [createRendererAudioHostSdkDefinition()],
    })
    const consumer = createPlatformInstance({
      platformId: 'airi-audio-host-consumer-test',
      instanceId: 'renderer-consumer',
      role: 'slave',
      masterInstanceId: 'renderer-main',
      transport: network.bind('renderer-consumer'),
    })
    await host.start()
    await consumer.start()
    vi.mocked(getRendererPlatformHost).mockReturnValue(Promise.resolve(consumer))

    const result = await requestPlaybackSpeechAnalysis()
    expect(result.outcome).toBe('accepted')
    if (result.outcome !== 'accepted')
      return

    expect(result.session.targetInstanceId).toBe('renderer-main')
    expect(result.session.generation).toBe(1)
    expect(result.session.leaseDurationMs).toBe(30_000)
    const frames: number[] = []
    const stopFrames = result.session.subscribe(frame => frames.push(frame.rms))
    const ended = vi.fn()
    result.session.onEnd(ended)
    emitFrame?.({ at: 1, rms: 0.5, mouthOpen: 0.25 })
    await vi.waitFor(() => {
      expect(frames).toEqual([0.5])
    })

    await result.session.release()
    stopFrames()
    expect(close).toHaveBeenCalledOnce()
    expect(ended).toHaveBeenCalledWith('released')
    expect(frames).toEqual([0.5])
    await host.stop()
    await consumer.stop()
  })
})
