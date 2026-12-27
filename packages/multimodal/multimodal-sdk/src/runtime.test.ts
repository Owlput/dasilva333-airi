import { describe, expect, it, vi } from 'vitest'

import { getAudioCaptureRuntime, getBrowserCaptureRuntime, getMultimodalInputRuntime, getSpeechAnalysisRuntime, registerAudioCaptureRuntime, registerSpeechAnalysisRuntime } from './runtime'

describe('multimodal capture runtime', () => {
  it('requires an implementation provider to be registered', () => {
    expect(() => getBrowserCaptureRuntime()).toThrow('Browser capture runtime is not registered')
  })

  it('returns the provider registered by a runtime plugin', () => {
    const runtime = {
      sourcesAndSinks: {
        list: vi.fn(),
        requestAccess: vi.fn(),
        openSource: vi.fn(),
        watch: vi.fn(),
      },
      useAudioRecorder: vi.fn(),
    }
    const withdraw = registerAudioCaptureRuntime(runtime)

    expect(getAudioCaptureRuntime()).toBe(runtime)

    withdraw()
    expect(() => getAudioCaptureRuntime()).toThrow('Audio capture runtime is not registered')
  })

  it('requires an input helper runtime provider', () => {
    expect(() => getMultimodalInputRuntime()).toThrow('Multimodal input runtime is not registered')
  })

  it('requires and returns a speech analysis runtime provider', () => {
    expect(() => getSpeechAnalysisRuntime()).toThrow('Speech analysis runtime is not registered')

    const runtime = {
      create: vi.fn(),
    }
    const withdraw = registerSpeechAnalysisRuntime(runtime)

    expect(getSpeechAnalysisRuntime()).toBe(runtime)
    withdraw()
    expect(() => getSpeechAnalysisRuntime()).toThrow('Speech analysis runtime is not registered')
  })
})
