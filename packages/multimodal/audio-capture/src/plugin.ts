import { defineMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk'

import { useAudioDevice } from './audio-device'
import { useAudioRecorder } from './audio-recorder'
import { createSpeechAnalysisRuntime } from './speech-analysis'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-audio-capture',
  install: (registrar) => {
    const withdrawAudio = registrar.registerAudioCaptureRuntime({
      useAudioDevice,
      useAudioRecorder,
    })
    const withdrawSpeech = registrar.registerSpeechAnalysisRuntime(createSpeechAnalysisRuntime())
    return () => {
      withdrawSpeech()
      withdrawAudio()
    }
  },
})
