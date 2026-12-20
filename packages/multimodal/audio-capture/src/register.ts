import { registerAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'

import { useAudioDevice } from './audio-device'
import { useAudioRecorder } from './audio-recorder'

registerAudioCaptureRuntime({
  useAudioDevice,
  useAudioRecorder,
})
