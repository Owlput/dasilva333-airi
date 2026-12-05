/**
 * The one configuration every ONNX model path uses.
 *
 * onnxruntime-web loads *two* files at runtime — a `.wasm` binary and the `.mjs`
 * loader that instantiates it — and it fetches them from `env.wasm.wasmPaths`.
 * If that URL is written down by hand in each worker, as it used to be, then
 * bumping the dependency leaves the old binaries loading beside new JavaScript,
 * and nothing catches it until a session fails in the browser.
 *
 * So both files are imported here as `?url` assets. The bundler emits them once,
 * next to the runtime that needs them, and the runtime version and the artifact
 * version cannot disagree because nothing is versioned twice.
 *
 * The `jsep` build is the one bundled: it is the variant with the WebGPU
 * execution provider, and it also serves plain WASM sessions, so a single pair of
 * artifacts covers every engine in the repo. Bundling the non-jsep pair as well
 * would double the payload for no additional capability.
 *
 * NOTICE: these have to stay `?url` imports built by an *application* build.
 * Vite's library mode inlines assets, which turns the 24 MB binary into a
 * `data:application/wasm;base64` string inside the JavaScript — once per import
 * site, so two entries sharing this module produced a 97 MB chunk. Serving the
 * files beside the runtime is the whole point of importing them this way.
 */

import type { OrtHostEnvironment } from './threads'

import loaderArtifact from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs?url'
import wasmArtifact from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url'

import { env } from 'onnxruntime-web'

import { resolveThreadCount } from './threads'

/** The emitted artifact URLs, exposed so a caller can log what is actually loaded. */
export const ORT_ARTIFACTS = {
  wasm: wasmArtifact,
  mjs: loaderArtifact,
} as const

let configured = false

/**
 * Configure the runtime and point it at the bundled artifacts.
 *
 * Idempotent: the first call wins and later ones are no-ops. That matters because
 * a worker usually has several importers (its own module graph, a shared helper, a
 * lazy `import()`), and the previous state of the world was that whichever
 * `ensureOrtConfigured()` ran last decided the thread count.
 *
 * Call it once at the top of a worker entry, before any session is created.
 */
export function configureOrt(host: OrtHostEnvironment = detectHost()): void {
  if (configured)
    return
  configured = true

  env.wasm.wasmPaths = { wasm: ORT_ARTIFACTS.wasm, mjs: ORT_ARTIFACTS.mjs }
  env.wasm.numThreads = resolveThreadCount(host)
  env.wasm.simd = true
  // The proxy moves inference into its own worker via the asyncify build, which
  // is a third artifact we do not ship and a second thread hop nothing here wants.
  env.wasm.proxy = false
}

/** Read the isolation and core count from globals, treating absence as "unknown". */
function detectHost(): OrtHostEnvironment {
  const host: OrtHostEnvironment = {}
  if (typeof crossOriginIsolated !== 'undefined')
    host.crossOriginIsolated = crossOriginIsolated
  if (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number')
    host.hardwareConcurrency = navigator.hardwareConcurrency
  return host
}
