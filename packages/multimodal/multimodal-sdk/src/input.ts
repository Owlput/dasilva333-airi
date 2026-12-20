import type { MediaHost } from './host'
import type {
  ApplicationMediaStreamOptions,
  ChatImageAttachment,
  LiveMediaStreamCapture,
  ScreenCaptureSourceOptions,
} from './runtime'
import type { SourceConnection, SourceRequirement } from './source'
import type { ImageMediaAsset } from './types'

import { getMultimodalInputRuntime } from './runtime'

export type {
  ApplicationMediaStreamOptions,
  ChatImageAttachment,
  LiveMediaStreamCapture,
  ScreenCaptureRequest,
  ScreenCaptureResult,
  ScreenCaptureSourceOptions,
} from './runtime'

export function addChatImageAttachmentSource(host: MediaHost, attachment: ChatImageAttachment): Promise<ImageMediaAsset> {
  return getMultimodalInputRuntime().addChatImageAttachmentSource(host, attachment)
}

export function openLiveMediaStream(
  source: SourceConnection,
  options: { host?: MediaHost, requirement?: SourceRequirement } = {},
): Promise<LiveMediaStreamCapture> {
  return getMultimodalInputRuntime().openLiveMediaStream(source, options)
}

export function appMediaStreamSource(options: ApplicationMediaStreamOptions): SourceConnection {
  return getMultimodalInputRuntime().appMediaStreamSource(options)
}

export function screenCaptureSource(options: ScreenCaptureSourceOptions): SourceConnection {
  return getMultimodalInputRuntime().screenCaptureSource(options)
}
