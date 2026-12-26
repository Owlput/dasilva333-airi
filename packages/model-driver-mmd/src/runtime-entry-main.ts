import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { wrapRuntimeDriverManager } from '@proj-airi/stage-renderer-sdk/host'

import { createManager as createMMDManager } from './manager'
import { MMD_MANIFEST } from './manifest'

export const manifest = MMD_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createMMDManager(handle), './electron-renderer.mjs')
}
