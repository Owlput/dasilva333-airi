import { describe, expect, it, vi } from 'vitest'

import { getAudioCaptureRuntime, getBrowserCaptureRuntime, getMultimodalInputRuntime, registerAudioCaptureRuntime } from './runtime'

describe('multimodal capture runtime', () => {
  it('requires an implementation provider to be registered', () => {
    expect(() => getBrowserCaptureRuntime()).toThrow('Browser capture runtime is not registered')
  })

  it('returns the provider registered by the runtime loader', () => {
    const runtime = {
      useAudioDevice: vi.fn(),
      useAudioRecorder: vi.fn(),
    }
    registerAudioCaptureRuntime(runtime)

    expect(getAudioCaptureRuntime()).toBe(runtime)
  })

  it('requires an input helper runtime provider', () => {
    expect(() => getMultimodalInputRuntime()).toThrow('Multimodal input runtime is not registered')
  })
})
