import { registerImageFileSourceRuntime } from '@proj-airi/multimodal-sdk'

import { addImageFileSource, probeImageFile } from './index'

registerImageFileSourceRuntime({
  addImageFileSource,
  probeImageFile,
})
