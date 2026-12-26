import type { SpeechAnalysisFrame } from '@proj-airi/multimodal-sdk'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWLipSyncNode } from 'wlipsync'

import { createSpeechAnalysisRuntime } from './speech-analysis'

vi.mock('wlipsync', () => ({
  createWLipSyncNode: vi.fn(),
}))

const createWLipSyncNodeMock = vi.mocked(createWLipSyncNode)

function createAudioContextWithAnalyser(sampleLevel: number) {
  const analyser = {
    fftSize: 0,
    getFloatTimeDomainData: vi.fn((target: Float32Array) => target.fill(sampleLevel)),
    disconnect: vi.fn(),
  }
  const audioContext = {
    audioWorklet: {},
    createAnalyser: vi.fn(() => analyser),
  } as never
  return { audioContext, analyser }
}

describe('multimodal speech analysis runtime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    createWLipSyncNodeMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('converts analyzer readings to low-rate speech frames', async () => {
    const node = {
      volume: 0.5,
      weights: { A: 0.4, E: 0, I: 0, O: 0, U: 0, S: 0 },
      disconnect: vi.fn(),
    }
    createWLipSyncNodeMock.mockResolvedValue(node as never)

    const { audioContext } = createAudioContextWithAnalyser(0.25)
    const runtime = createSpeechAnalysisRuntime()
    const session = await runtime.create({ audioContext })
    const frames: SpeechAnalysisFrame[] = []
    session.subscribe(frame => frames.push(frame))

    vi.advanceTimersByTime(33)

    expect(frames).toHaveLength(1)
    // RMS comes from the waveform, not the wLipSync volume used for mouth shaping.
    expect(frames[0]?.rms).toBeCloseTo(0.25)
    expect(frames[0]?.mouthOpen).toBeGreaterThanOrEqual(0)
    expect(frames[0]?.mouthOpen).toBeLessThanOrEqual(1)
    expect(frames[0]?.viseme).toBe('A')
    expect(frames[0]?.at).toBeTypeOf('number')

    await session.close()
  })

  it('connects the shared analyzer to sources and closes it with a final silent frame', async () => {
    const node = {
      volume: 0.3,
      weights: { A: 0.4, E: 0.2, I: 0, O: 0, U: 0, S: 0 },
      disconnect: vi.fn(),
    }
    createWLipSyncNodeMock.mockResolvedValue(node as never)

    const { audioContext, analyser } = createAudioContextWithAnalyser(0.2)
    const runtime = createSpeechAnalysisRuntime()
    const session = await runtime.create({ audioContext })
    const source = {
      connect: vi.fn(),
      disconnect: vi.fn(),
    } as never
    const frames: SpeechAnalysisFrame[] = []
    session.subscribe(frame => frames.push(frame))

    session.connectSource(source)
    expect(vi.mocked(source.connect)).toHaveBeenCalledWith(node)
    expect(vi.mocked(source.connect)).toHaveBeenCalledWith(analyser)

    await session.close()
    expect(frames.at(-1)).toMatchObject({ rms: 0, mouthOpen: 0 })
    expect(vi.mocked(source.disconnect)).toHaveBeenCalledWith(node)
    expect(vi.mocked(source.disconnect)).toHaveBeenCalledWith(analyser)
    expect(analyser.disconnect).toHaveBeenCalled()
    expect(node.disconnect).toHaveBeenCalled()

    const countAtClose = frames.length
    vi.advanceTimersByTime(100)
    expect(frames).toHaveLength(countAtClose)
  })

  it('refuses an AudioContext without AudioWorklet support', async () => {
    const runtime = createSpeechAnalysisRuntime()
    await expect(runtime.create({ audioContext: {} as AudioContext })).rejects.toThrow('AudioWorklet')
  })
})
