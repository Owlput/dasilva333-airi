import { defineMultimodalRuntimePlugin, registerElectronScreenCaptureMainRuntime } from '@proj-airi/multimodal-sdk'

import {
  captureElectronScreenSnapshot,
  checkMacOSScreenCapturePermission,
  initScreenCaptureForMain,
  initScreenCaptureForWindow,
  listElectronDesktopSources,
  requestMacOSScreenCapturePermission,
} from './main/index'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-electron-screen-capture-main',
  install: () => registerElectronScreenCaptureMainRuntime({
    initScreenCaptureForMain,
    initScreenCaptureForWindow,
    captureElectronScreenSnapshot,
    listElectronDesktopSources,
    checkMacOSScreenCapturePermission,
    requestMacOSScreenCapturePermission,
  }),
})
