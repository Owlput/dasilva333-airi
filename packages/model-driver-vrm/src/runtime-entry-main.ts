import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { wrapRuntimeDriverManager } from '@proj-airi/stage-renderer-sdk/host'

import { createManager as createVRMManager } from './manager'
import { VRM_MANIFEST } from './manifest'

export const manifest = VRM_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createVRMManager(handle), './electron-renderer.mjs')
}
