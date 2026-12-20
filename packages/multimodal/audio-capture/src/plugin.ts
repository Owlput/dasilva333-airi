import { defineMultimodalRuntimePlugin, registerAudioCaptureRuntime } from '@proj-airi/multimodal-sdk'

import { useAudioDevice } from './audio-device'
import { useAudioRecorder } from './audio-recorder'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-audio-capture',
  install: () => registerAudioCaptureRuntime({
    useAudioDevice,
    useAudioRecorder,
  }),
})
