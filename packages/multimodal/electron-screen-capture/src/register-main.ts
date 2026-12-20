import { registerElectronScreenCaptureMainRuntime } from '@proj-airi/multimodal-sdk'

import {
  captureElectronScreenSnapshot,
  checkMacOSScreenCapturePermission,
  initScreenCaptureForMain,
  initScreenCaptureForWindow,
  listElectronDesktopSources,
  requestMacOSScreenCapturePermission,
} from './main/index'

registerElectronScreenCaptureMainRuntime({
  initScreenCaptureForMain,
  initScreenCaptureForWindow,
  captureElectronScreenSnapshot,
  listElectronDesktopSources,
  checkMacOSScreenCapturePermission,
  requestMacOSScreenCapturePermission,
})
