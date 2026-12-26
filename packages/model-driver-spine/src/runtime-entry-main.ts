import type { RegistryHandle } from '@proj-airi/stage-renderer-sdk'

import { wrapRuntimeDriverManager } from '@proj-airi/stage-renderer-sdk/host'

import { createManager as createSpineManager } from './manager'
import { SPINE_MANIFEST } from './manifest'

export const manifest = SPINE_MANIFEST

export function createManager(handle: RegistryHandle) {
  return wrapRuntimeDriverManager(createSpineManager(handle), './electron-renderer.mjs')
}
