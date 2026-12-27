import { defineMultimodalRuntimePlugin } from '@proj-airi/multimodal-sdk'

import {
  captureElectronScreenSnapshot,
  checkMacOSScreenCapturePermission,
  initScreenCaptureForMain,
  initScreenCaptureForWindow,
  listElectronDesktopSources,
  requestMacOSScreenCapturePermission,
} from './main/index'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-electron-screen-capture',
  install: registrar => registrar.registerElectronScreenCaptureMainRuntime({
    initScreenCaptureForMain,
    initScreenCaptureForWindow,
    captureElectronScreenSnapshot,
    listElectronDesktopSources,
    checkMacOSScreenCapturePermission,
    requestMacOSScreenCapturePermission,
  }),
})
