import { registerBrowserCaptureRuntime } from '@proj-airi/multimodal-sdk'

import { cameraSource, displaySource, listCameraSources, listMicrophoneSources, microphoneSource } from './index'

registerBrowserCaptureRuntime({
  microphoneSource,
  cameraSource,
  displaySource,
  listMicrophoneSources,
  listCameraSources,
})
