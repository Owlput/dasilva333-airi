import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { wrapRuntimeDriverManager } from '@proj-airi/stage-renderer-sdk/host'

import { createManager as createLive2DManager } from './manager'
import { LIVE2D_MANIFEST } from './manifest'

export const manifest = LIVE2D_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createLive2DManager(handle), './electron-renderer.mjs')
}
