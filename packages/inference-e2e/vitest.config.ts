/**
 * End-to-end inference runs in a real browser, which is the only place the stack
 * actually works: a real `Worker`, a real wasm module, a real model.
 *
 * This project is deliberately **not** listed in the root `vitest.config.ts`.
 * It drives a real browser and real models, so it is run on purpose
 * (`pnpm -F @proj-airi/inference-e2e test`) rather than on every `pnpm test`.
 *
 * Three choices here are what make the run work at all:
 *
 * - **One browser binary, two launch modes, chosen by `AIRI_E2E_GPU`.** Both
 *   modes use `channel: 'chromium'` — the full binary in new-headless mode — for
 *   a reason that is not about the GPU: it is the only build whose origin quota
 *   fits a 1.5 GB model. The default mode passes `--disable-gpu`, which hides the
 *   adapter while leaving `navigator.gpu` in place, so `requestAdapter()`
 *   resolves `null`: exactly how a machine without a usable GPU looks to the
 *   engines, which then take their real WASM fallback. `AIRI_E2E_GPU=1` passes
 *   `--force_high_performance_gpu` instead, exposing the real adapter (an Intel
 *   Xe adapter with `shader-f16` on the machine this was written on) that the
 *   WebGPU-only engines require. Measured, not assumed — see
 *   `docs/project-testing-parity.md`.
 * - **Model files are served from disk by `src/support/commands.ts`**, which
 *   routes `huggingface.co` (and its CDN) through a `model-cache/` directory and
 *   records anything it has to download once. No engine needs its own cache
 *   seeding, a warm run touches the network zero times, and the cache cannot go
 *   stale against the engine's own file list: the browser asks, the router
 *   answers.
 * - **`noDiscovery` + explicit `include`.** Vite's dependency discovery happens
 *   inside* the worker, and a late discovery makes it re-optimize and reload
 *   the page mid-test, killing the worker that is still loading. Every bare
 *   import this graph has is listed below, so nothing is left to discover.
 */

import { resolve } from 'node:path'
import { env } from 'node:process'

import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

import { installModelCache, saveArtifact } from './src/support/commands'

const repo = resolve(import.meta.dirname, '..', '..')

/**
 * The WebGPU suites need an adapter, and only the full Chromium binary has one.
 * Off by default so an ordinary run measures what most users actually run; the
 * engine suites skip with a reason instead of failing when it is unset.
 */
const useGpu = env.AIRI_E2E_GPU === '1'

/**
 * The workspace packages this suite drives. They are private and source-only, so
 * there is no built artifact to import; aliasing them also keeps them out of the
 * dependency optimizer, which is what breaks their workers (a pre-bundled
 * `client.ts` lands in `node_modules/.vite/deps/`, where its
 * `new Worker(new URL('./worker.ts', import.meta.url))` points at a directory
 * that has no worker in it, and the client's first request then hangs).
 */
const sourcePackages = {
  '@proj-airi/inference-kokoro': resolve(repo, 'plugins', 'inference-kokoro', 'src'),
  '@proj-airi/inference-needle': resolve(repo, 'plugins', 'inference-needle', 'src'),
  '@proj-airi/inference-onnxruntime': resolve(repo, 'plugins', 'inference-onnxruntime', 'src'),
  '@proj-airi/inference-sdk': resolve(repo, 'packages', 'inference-sdk', 'src'),
  '@proj-airi/inference-transformers': resolve(repo, 'plugins', 'inference-transformers', 'src'),
  '@proj-airi/inference-web-llm': resolve(repo, 'plugins', 'inference-web-llm', 'src'),
  '@proj-airi/inference-web-rwkv': resolve(repo, 'plugins', 'inference-web-rwkv', 'src'),
  '@proj-airi/onnx-runner': resolve(repo, 'packages', 'onnx-runner', 'src'),
  '@proj-airi/stage-shared': resolve(repo, 'packages', 'stage-shared', 'src'),
  '@proj-airi/vad': resolve(repo, 'packages', 'vad', 'src'),
  '@proj-airi/worker-sdk': resolve(repo, 'packages', 'worker-sdk', 'src'),
}

export default defineConfig({
  // The cache is served at the dev server root, so a model request is answered
  // by redirecting to `/<host>/<path>` and letting the static middleware stream
  // the file. See `src/support/commands.ts` for why it is a redirect.
  publicDir: resolve(import.meta.dirname, 'model-cache'),
  resolve: { alias: sourcePackages },
  server: {
    // The worker entries live in another workspace package, so the dev server has
    // to be allowed to read the whole repo.
    fs: { allow: [repo] },
    // Cached model files are reached by redirecting a cross-origin `fetch` at an
    // `https://huggingface.co` URL onto this server. Chromium applies CORS to the
    // redirect's *target*, so every response here has to allow any origin — the
    // cache is otherwise correct but every engine reports "Failed to fetch".
    headers: { 'access-control-allow-origin': '*' },
  },
  optimizeDeps: {
    noDiscovery: true,
    exclude: Object.keys(sourcePackages),
    include: [
      '@cryscan/web-rwkv-wasm',
      '@huggingface/transformers',
      '@mlc-ai/web-llm',
      '@moeru/eventa',
      '@moeru/std',
      'kokoro-js',
      'onnxruntime-web',
      // `@moeru/eventa` reaches picomatch, which is CommonJS: served raw, its
      // `module.exports` has no `default` export and the import throws.
      'picomatch',
      'tesseract.js',
    ],
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    globalSetup: ['./global-setup.ts'],
    // A first run downloads whatever the cache does not have yet, compiles wasm
    // and loads a model; a warm run is seconds. The budget is set for the cold
    // case, because a timeout on a cold run only teaches the reader to delete the
    // cache. A genuine hang still fails, just later than a unit test would.
    testTimeout: 900_000,
    hookTimeout: 900_000,
    // One file at a time. The engines are single-tenant by design, and the
    // per-file setup clears the origin's Cache Storage — running two files at
    // once would let one file delete the cache another is still loading from.
    fileParallelism: false,
    setupFiles: ['./src/support/browser-setup.ts'],
    browser: {
      enabled: true,
      provider: playwright({
        // The full binary in both modes: it is the only one whose origin quota
        // (with `--unlimited-storage`, ~2.4 GB here) fits a model like Moondream's
        // 1.5 GB, and the only one that can expose a WebGPU adapter at all. The
        // mode is a launch flag, not a different browser.
        //
        // `--disable-gpu` hides the adapter without hiding `navigator.gpu`, which
        // is exactly how a machine without a usable GPU looks to the engines, so
        // the CPU run exercises their real WASM fallback.
        //
        // NOTICE: on a hybrid-graphics machine Chromium asks the OS for its default
        // adapter and gets the *integrated* one (`intel/gen-9` here), even though
        // `requestAdapter({ powerPreference: 'high-performance' })` — which the
        // engines do not pass — reports `nvidia/turing`. The preference is
        // process-wide and set at launch, so it also covers the workers the engines
        // spawn; without it a GPU run silently measures the iGPU.
        launchOptions: {
          channel: 'chromium',
          args: useGpu
            ? ['--unlimited-storage', '--force_high_performance_gpu']
            : ['--unlimited-storage', '--disable-gpu'],
        },
      }),
      headless: true,
      // One browser, one page per test file. The engines are heavy and
      // single-tenant by design, so files run one after another; a shared browser
      // is still worth it because Cache Storage and the disk cache survive.
      instances: [{ browser: 'chromium' }],
      commands: { installModelCache, saveArtifact },
    },
  },
})
