import { registerMultimodalInputRuntime } from '@proj-airi/multimodal-sdk'

import { addChatImageAttachmentSource, appMediaStreamSource, openLiveMediaStream, screenCaptureSource } from './index'

registerMultimodalInputRuntime({
  addChatImageAttachmentSource,
  appMediaStreamSource,
  openLiveMediaStream,
  screenCaptureSource,
})
