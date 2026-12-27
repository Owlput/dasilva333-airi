import type { AudioDeviceController, AudioRecorderController } from '@proj-airi/multimodal-sdk'

import { registerAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'
import { describe, expect, it, vi } from 'vitest'

import { useAudioDevice } from './audio-device'
import { useAudioRecorder } from './audio-recorder'

describe('audio input availability fallback', () => {
  it('returns inert device and recorder controllers when the runtime is not loaded', async () => {
    const device = useAudioDevice(true)
    expect(device.available).toBe(false)
    expect(device.audioInputs.value).toEqual([])
    expect(device.audioOutputs.value).toEqual([])
    expect(device.stream.value).toBeUndefined()
    await expect(device.askPermission()).resolves.toBeUndefined()
    await expect(device.startStream()).resolves.toBeUndefined()
    expect(() => device.stopStream()).not.toThrow()

    const recorder = useAudioRecorder(device.stream)
    expect(recorder.recording.value).toBeUndefined()
    expect(recorder.isRecording.value).toBe(false)
    await expect(recorder.startRecord()).resolves.toBeUndefined()
    await expect(recorder.stopRecord()).resolves.toBeUndefined()
    expect(typeof recorder.onStopRecord(async () => {})).toBe('function')
    await expect(recorder.dispose()).resolves.toBeUndefined()
  })

  it('still delegates to the registered capture runtime', () => {
    const device = { available: true } as AudioDeviceController
    const recorder = {} as AudioRecorderController
    const runtime = {
      useAudioDevice: vi.fn(() => device),
      useAudioRecorder: vi.fn(() => recorder),
    }
    const withdraw = registerAudioCaptureRuntime(runtime)

    try {
      expect(useAudioDevice(true)).toBe(device)
      expect(useAudioDevice(true).available).toBe(true)
      expect(useAudioRecorder(device.stream)).toBe(recorder)
      expect(runtime.useAudioDevice).toHaveBeenCalledWith(true)
    }
    finally {
      withdraw()
    }
  })
})
