import { defineMultimodalRuntimePlugin, registerElectronScreenCaptureRendererRuntime } from '@proj-airi/multimodal-sdk'

import { setupElectronScreenCapture } from './renderer'
import { useElectronScreenCapture } from './vue'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-electron-screen-capture-renderer',
  install: () => registerElectronScreenCaptureRendererRuntime({
    setupElectronScreenCapture,
    useElectronScreenCapture,
  }),
})
