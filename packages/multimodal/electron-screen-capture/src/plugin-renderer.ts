import { defineMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk'

import { setupElectronScreenCapture } from './renderer'
import { useElectronScreenCapture } from './vue'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-electron-screen-capture',
  install: registrar => registrar.registerElectronScreenCaptureRendererRuntime({
    setupElectronScreenCapture,
    useElectronScreenCapture,
  }),
})
