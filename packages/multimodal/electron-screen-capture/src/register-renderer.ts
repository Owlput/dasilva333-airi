import { registerElectronScreenCaptureRendererRuntime } from '@proj-airi/multimodal-sdk'

import { setupElectronScreenCapture } from './renderer'
import { useElectronScreenCapture } from './vue'

registerElectronScreenCaptureRendererRuntime({
  setupElectronScreenCapture,
  useElectronScreenCapture,
})
