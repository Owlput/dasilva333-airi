import { defineMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk'

import { createAudioSourcesAndSinksRuntime } from './audio-device'
import { useAudioRecorder } from './audio-recorder'
import { createSpeechAnalysisRuntime } from './speech-analysis'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-audio-capture',
  install: (registrar) => {
    const withdrawAudio = registrar.registerAudioCaptureRuntime({
      sourcesAndSinks: createAudioSourcesAndSinksRuntime(),
      useAudioRecorder,
    })
    const withdrawSpeech = registrar.registerSpeechAnalysisRuntime(createSpeechAnalysisRuntime())
    return () => {
      withdrawSpeech()
      withdrawAudio()
    }
  },
})
