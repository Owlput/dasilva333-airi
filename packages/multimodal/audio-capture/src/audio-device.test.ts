import type { LiveMediaStreamCapture } from '@proj-airi/multimodal-sdk'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAudioSourcesAndSinksRuntime } from './audio-device'

const sdk = vi.hoisted(() => ({
  microphoneSource: vi.fn(),
  openLiveMediaStream: vi.fn(),
}))

vi.mock('@proj-airi/multimodal-sdk', () => ({
  getBrowserCaptureRuntime: () => ({ microphoneSource: sdk.microphoneSource }),
  openLiveMediaStream: sdk.openLiveMediaStream,
}))

afterEach(() => {
  vi.unstubAllGlobals()
  sdk.microphoneSource.mockReset()
  sdk.openLiveMediaStream.mockReset()
})

describe('browser audio source/sink adapter', () => {
  it('maps media devices into sources and sinks and watches device changes', async () => {
    const listener = vi.fn()
    const addEventListener = vi.fn()
    const removeEventListener = vi.fn()
    vi.stubGlobal('navigator', {
      mediaDevices: {
        enumerateDevices: vi.fn(async () => [
          { deviceId: 'mic-1', kind: 'audioinput', label: 'Desk microphone' },
          { deviceId: 'speaker-1', kind: 'audiooutput', label: 'Desk speakers' },
          { deviceId: 'camera-1', kind: 'videoinput', label: 'Camera' },
          { deviceId: '', kind: 'audioinput', label: 'Unavailable microphone' },
        ]),
        addEventListener,
        removeEventListener,
      },
    })
    const runtime = createAudioSourcesAndSinksRuntime()

    await expect(runtime.list()).resolves.toEqual({
      sources: [{ id: 'mic-1', label: 'Desk microphone' }],
      sinks: [{ id: 'speaker-1', label: 'Desk speakers' }],
    })
    const unwatch = runtime.watch(listener)
    expect(addEventListener).toHaveBeenCalledWith('devicechange', listener)
    unwatch()
    expect(removeEventListener).toHaveBeenCalledWith('devicechange', listener)
  })

  it('opens and releases browser sources through the capture runtime', async () => {
    const source = {}
    const capture: LiveMediaStreamCapture = {
      stream: {} as MediaStream,
      runId: 'run-1',
      outcome: new Promise(() => {}),
      stop: vi.fn(async () => ({ status: 'stopped' as const })),
    }
    sdk.microphoneSource.mockReturnValue(source)
    sdk.openLiveMediaStream.mockResolvedValue(capture)
    const runtime = createAudioSourcesAndSinksRuntime()
    const constraints = { echoCancellation: true }

    await expect(runtime.openSource(constraints)).resolves.toBe(capture)
    expect(sdk.microphoneSource).toHaveBeenCalledWith({
      id: 'microphone:audio-device',
      constraints,
    })

    await runtime.requestAccess(constraints)
    expect(sdk.microphoneSource).toHaveBeenLastCalledWith({
      id: 'microphone:audio-device:permission',
      constraints,
    })
    expect(capture.stop).toHaveBeenCalledOnce()
  })
})
