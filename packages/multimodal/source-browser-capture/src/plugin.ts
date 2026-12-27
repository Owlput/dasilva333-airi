import { defineMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk'

import { cameraSource, displaySource, listCameraSources, listMicrophoneSources, microphoneSource } from './index'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-source-browser-capture',
  install: registrar => registrar.registerBrowserCaptureRuntime({
    microphoneSource,
    cameraSource,
    displaySource,
    listMicrophoneSources,
    listCameraSources,
  }),
})
