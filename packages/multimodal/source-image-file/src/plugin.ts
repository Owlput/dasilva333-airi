import { defineMultimodalRuntimePlugin, registerImageFileSourceRuntime } from '@proj-airi/multimodal-sdk'

import { addImageFileSource, probeImageFile } from './index'

export default defineMultimodalRuntimePlugin({
  id: 'multimodal-source-image-file',
  install: () => registerImageFileSourceRuntime({
    addImageFileSource,
    probeImageFile,
  }),
})
