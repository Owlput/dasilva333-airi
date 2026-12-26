import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { createManager as createSpineManager } from '../../../model-driver-spine/src/manager'
import { SPINE_MANIFEST } from '../../../model-driver-spine/src/manifest'
import { wrapRuntimeDriverManager } from './runtime-driver-manager'

export const manifest = SPINE_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createSpineManager(handle), {
    bundle: './runtime-spine-driver.mjs',
    picker: './runtime-spine-driver-picker.mjs',
  })
}
