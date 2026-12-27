import type { AudioSink, AudioSource, AudioSourceSinkInventory, AudioSourceSinkRuntime, LiveMediaStreamCapture } from '@proj-airi/multimodal-sdk'

import { getBrowserCaptureRuntime, openLiveMediaStream } from '@proj-airi/multimodal-sdk'

function mediaDevices(): MediaDevices | undefined {
  if (typeof navigator === 'undefined')
    return undefined
  return navigator.mediaDevices
}

/** Browser audio-device operations consumed by the SDK's audio source/sink manager. */
export function createAudioSourcesAndSinksRuntime(): AudioSourceSinkRuntime {
  return {
    async list(): Promise<AudioSourceSinkInventory> {
      const devices = await mediaDevices()?.enumerateDevices()
      const sources: AudioSource[] = []
      const sinks: AudioSink[] = []
      for (const device of devices ?? []) {
        if (!device.deviceId)
          continue
        if (device.kind === 'audioinput')
          sources.push({ id: device.deviceId, label: device.label })
        else if (device.kind === 'audiooutput')
          sinks.push({ id: device.deviceId, label: device.label })
      }
      return { sources, sinks }
    },

    async requestAccess(constraints: MediaTrackConstraints): Promise<void> {
      const capture = await openLiveMediaStream(getBrowserCaptureRuntime().microphoneSource({
        id: 'microphone:audio-device:permission',
        constraints,
      }))
      await capture.stop()
    },

    openSource(constraints: MediaTrackConstraints): Promise<LiveMediaStreamCapture> {
      return openLiveMediaStream(getBrowserCaptureRuntime().microphoneSource({
        id: 'microphone:audio-device',
        constraints,
      }))
    },

    watch(listener: () => void): () => void {
      const devices = mediaDevices()
      if (!devices?.addEventListener)
        return () => {}
      devices.addEventListener('devicechange', listener)
      return () => devices.removeEventListener('devicechange', listener)
    },
  }
}
