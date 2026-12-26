import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { createManager as createVRMManager } from '../../../model-driver-vrm/src/manager'
import { VRM_MANIFEST } from '../../../model-driver-vrm/src/manifest'
import { wrapRuntimeDriverManager } from './runtime-driver-manager'

export const manifest = VRM_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createVRMManager(handle), {
    bundle: './runtime-vrm-driver.mjs',
    picker: './runtime-vrm-driver-picker.mjs',
  })
}
