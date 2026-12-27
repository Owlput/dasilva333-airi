import type { AudioDeviceController } from '@proj-airi/multimodal-sdk'

import { getAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'
import { computed, ref, shallowRef } from 'vue'

function createUnavailableAudioDevice(): AudioDeviceController {
  const selectedAudioInput = ref('')
  const selectedAudioOutput = ref('')

  return {
    available: false,
    audioInputs: ref<MediaDeviceInfo[]>([]),
    audioOutputs: ref<MediaDeviceInfo[]>([]),
    selectedAudioInput,
    selectedAudioInputLabel: computed(() => 'Unknown Device'),
    selectedAudioOutput,
    selectedAudioOutputLabel: computed(() => 'Default Output Device'),
    stream: shallowRef<MediaStream>(),
    deviceConstraints: computed<MediaStreamConstraints>(() => ({ audio: true })),
    async askPermission() {},
    async startStream() { return undefined },
    stopStream() {},
  }
}

/**
 * Application-facing audio input interface. Device selection and the SDK
 * capture run are supplied by the runtime loader's audio capture provider.
 */
export function useAudioDevice(requestPermission = false) {
  // Audio input is an optional runtime contribution. Setup code and settings
  // pages read the device controller eagerly, so a missing contribution must
  // leave an unavailable (empty/no-op) controller rather than throw during
  // component setup and blank the whole surface.
  let runtime
  try {
    runtime = getAudioCaptureRuntime()
  }
  catch {
    return createUnavailableAudioDevice()
  }
  return runtime.useAudioDevice(requestPermission)
}
