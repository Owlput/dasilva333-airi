import type { AudioRecorderController } from '@proj-airi/multimodal-sdk'

import { registerAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'
import { describe, expect, it, vi } from 'vitest'

import { useAudioRecorder } from './audio-recorder'

describe('audio recorder availability fallback', () => {
  it('returns an inert recorder controller when the runtime is not loaded', async () => {
    const recorder = useAudioRecorder(undefined)

    expect(recorder.recording.value).toBeUndefined()
    expect(recorder.isRecording.value).toBe(false)
    await expect(recorder.startRecord()).resolves.toBeUndefined()
    await expect(recorder.stopRecord()).resolves.toBeUndefined()
    expect(typeof recorder.onStopRecord(async () => {})).toBe('function')
    await expect(recorder.dispose()).resolves.toBeUndefined()
  })

  it('still delegates to the registered capture runtime', () => {
    const recorder = {} as AudioRecorderController
    const runtime = {
      sourcesAndSinks: {
        list: vi.fn(),
        requestAccess: vi.fn(),
        openSource: vi.fn(),
        watch: vi.fn(),
      },
      useAudioRecorder: vi.fn(() => recorder),
    }
    const withdraw = registerAudioCaptureRuntime(runtime)

    try {
      expect(useAudioRecorder(undefined)).toBe(recorder)
    }
    finally {
      withdraw()
    }
  })
})
