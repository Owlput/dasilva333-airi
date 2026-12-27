import type { SpeechAnalysisRuntime } from '@proj-airi/multimodal-sdk'

import { registerSpeechAnalysisRuntime } from '@proj-airi/multimodal-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  connectPlaybackAudioSource,
  createPlaybackAudioHostBackend,
  PLAYBACK_SPEECH_ANALYSIS_OPTIONS,
  registerPlaybackAudioHost,
} from './playback-audio-host'

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse())
    cleanup()
})

function installAnalyzer() {
  const connectSource = vi.fn()
  const close = vi.fn(async () => {})
  const runtime: SpeechAnalysisRuntime = {
    async create({ options }) {
      expect(options).toEqual(PLAYBACK_SPEECH_ANALYSIS_OPTIONS)
      return {
        connectSource,
        subscribe: () => () => {},
        close,
      }
    },
  }
  cleanups.push(registerSpeechAnalysisRuntime(runtime))
  return { connectSource, close }
}

describe('playback audio host', () => {
  it('starts a local analyzer for an accepted request and connects playback sources', async () => {
    const { connectSource, close } = installAnalyzer()
    const source = {} as AudioNode
    const nextSource = {} as AudioNode
    const audioContext = {} as AudioContext
    cleanups.push(registerPlaybackAudioHost({ audioContext, currentSources: () => [source] }))

    const result = await createPlaybackAudioHostBackend().start(
      { sourceClass: 'playback', analysisKind: 'speech' },
      { sessionId: 'audio-session', generation: 1, publishFrame: vi.fn() },
    )

    expect(result.outcome).toBe('started')
    expect(connectSource).toHaveBeenCalledWith(source)
    connectPlaybackAudioSource(nextSource)
    expect(connectSource).toHaveBeenCalledWith(nextSource)

    if (result.outcome === 'started') {
      await result.session.close()
      await result.session.close()
    }
    expect(close).toHaveBeenCalledOnce()
  })

  it('refuses when no playback host is registered', async () => {
    const backend = createPlaybackAudioHostBackend()
    await expect(backend.start(
      { sourceClass: 'playback', analysisKind: 'speech' },
      { sessionId: 'no-host', generation: 1, publishFrame: vi.fn() },
    )).resolves.toEqual({ outcome: 'refused', reason: 'unavailable' })
  })

  it('closes request-created analyzers when the playback host unregisters', async () => {
    const { close } = installAnalyzer()
    const unregister = registerPlaybackAudioHost({
      audioContext: {} as AudioContext,
      currentSources: () => [],
    })
    const result = await createPlaybackAudioHostBackend().start(
      { sourceClass: 'playback', analysisKind: 'speech' },
      { sessionId: 'closing-session', generation: 1, publishFrame: vi.fn() },
    )
    expect(result.outcome).toBe('started')

    unregister()
    await Promise.resolve()
    expect(close).toHaveBeenCalledOnce()
  })
})
