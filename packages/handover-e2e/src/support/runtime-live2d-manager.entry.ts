import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { createManager as createLive2DManager } from '../../../model-driver-live2d/src/manager'
import { LIVE2D_MANIFEST } from '../../../model-driver-live2d/src/manifest'
import { wrapRuntimeDriverManager } from './runtime-driver-manager'

export const manifest = LIVE2D_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createLive2DManager(handle), {
    bundle: './runtime-live2d-driver.mjs',
    picker: './runtime-live2d-driver-picker.mjs',
  })
}
