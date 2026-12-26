import { defineMultimodalRuntimePlugin, registerAudioCaptureRuntime, registerSpeechAnalysisRuntime } from '@proj-airi/multimodal-sdk'

import { useAudioDevice } from './audio-device'
import { useAudioRecorder } from './audio-recorder'
import { createSpeechAnalysisRuntime } from './speech-analysis'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-audio-capture',
  install: () => {
    const withdrawAudio = registerAudioCaptureRuntime({
      useAudioDevice,
      useAudioRecorder,
    })
    const withdrawSpeech = registerSpeechAnalysisRuntime(createSpeechAnalysisRuntime())
    return () => {
      withdrawSpeech()
      withdrawAudio()
    }
  },
})
