import type { ScreenCaptureSetSourceRequest, SerializableDesktopCapturerSource } from '@proj-airi/multimodal-sdk'
import type { SourcesOptions, systemPreferences } from 'electron'

import { defineInvokeEventa } from '@moeru/eventa'

export type { ScreenCaptureSetSourceRequest, SerializableDesktopCapturerSource } from '@proj-airi/multimodal-sdk'

export const screenCaptureGetSources = defineInvokeEventa<SerializableDesktopCapturerSource[], SourcesOptions>('eventa:invoke:electron:screen-capture:get-sources')
export const screenCaptureSetSourceEx = defineInvokeEventa<string, ScreenCaptureSetSourceRequest>('eventa:invoke:electron:screen-capture:set-source')
export const screenCaptureResetSource = defineInvokeEventa<void, string>('eventa:invoke:electron:screen-capture:reset-source')

export const screenCaptureCheckMacOSPermission = defineInvokeEventa<ReturnType<typeof systemPreferences.getMediaAccessStatus>>('eventa:invoke:electron:screen-capture:check-macos-permission')
export const screenCaptureRequestMacOSPermission = defineInvokeEventa<void>('eventa:invoke:electron:screen-capture:request-macos-permission')

export const screenCapture = {
  getSources: screenCaptureGetSources,
  setSource: screenCaptureSetSourceEx,
  resetSource: screenCaptureResetSource,
  checkMacOSPermission: screenCaptureCheckMacOSPermission,
  requestMacOSPermission: screenCaptureRequestMacOSPermission,
}
