import type { WasmFileset } from '@mediapipe/tasks-vision'

import visionWasmLoaderSource from './assets/wasm/vision_wasm_internal.js?raw'
import visionWasmBinaryPath from './assets/wasm/vision_wasm_internal.wasm?url'

/**
 * MediaPipe resolves a module worker's loader with dynamic `importScripts`
 * fallback. That fallback evaluates the loader as an ES module, where its
 * top-level `var ModuleFactory` is module-scoped instead of the global that
 * MediaPipe then reads. Append the global assignment and load the patched
 * loader from a blob so the runtime plugin needs no public WASM directory.
 *
 * The same SIMD fileset `FilesetResolver.forVisionTasks` would build from a
 * public directory; only its loader needs this module-worker bridge.
 */
let currentLoaderUrl: string | undefined

function createVisionWasmLoaderUrl(): string {
  // MediaPipe clears the global factory after initialization. A blob module is
  // cached by URL, so reusing one URL would skip its global assignment on the
  // next createFromOptions/reset. A fresh URL per read re-runs the bridge.
  if (currentLoaderUrl)
    URL.revokeObjectURL(currentLoaderUrl)
  currentLoaderUrl = URL.createObjectURL(new Blob([
    visionWasmLoaderSource,
    '\n;globalThis.custom_dbg = (...args) => console.warn(...args);\n',
    'globalThis.ModuleFactory = ModuleFactory;\n',
  ], { type: 'text/javascript' }))
  return currentLoaderUrl
}

export const visionTaskWasmFileset: WasmFileset = {
  get wasmLoaderPath() {
    return createVisionWasmLoaderUrl()
  },
  wasmBinaryPath: visionWasmBinaryPath,
}
