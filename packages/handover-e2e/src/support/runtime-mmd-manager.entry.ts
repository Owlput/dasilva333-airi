import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { createManager as createMMDManager } from '../../../model-driver-mmd/src/manager'
import { MMD_MANIFEST } from '../../../model-driver-mmd/src/manifest'
import { wrapRuntimeDriverManager } from './runtime-driver-manager'

export const manifest = MMD_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createMMDManager(handle), {
    bundle: './runtime-mmd-driver.mjs',
    picker: './runtime-mmd-driver-picker.mjs',
  })
}
