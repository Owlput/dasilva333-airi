import { defineMultimodalRuntimePlugin, registerMultimodalInputRuntime } from '@proj-airi/multimodal-sdk'

import { addChatImageAttachmentSource, appMediaStreamSource, openLiveMediaStream, screenCaptureSource } from './index'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-input',
  install: () => registerMultimodalInputRuntime({
    addChatImageAttachmentSource,
    appMediaStreamSource,
    openLiveMediaStream,
    screenCaptureSource,
  }),
})
