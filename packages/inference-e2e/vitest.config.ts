/**
 * End-to-end inference runs in a real browser, which is the only place the stack
 * actually works: a real `Worker`, a real wasm module, a real model.
 *
 * This project is deliberately **not** listed in the root `vitest.config.ts`.
 * It drives a real browser and a real 34 MB model, so it is run on purpose
 * (`pnpm -F @proj-airi/inference-e2e test`) rather than on every `pnpm test`.
 *
 * The model is cached twice, and the two halves are what make a run fast:
 * `global-setup.ts` downloads it to disk once (`model-cache/`, gitignored), the
 * dev server serves that copy, and `src/warm-model-cache.ts` seeds the library's
 * own Cache Storage from it — so the engine never re-downloads. Deleting
 * `model-cache/` only costs one download, not a broken run.
 */

import { resolve } from 'node:path'

import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

const repo = resolve(import.meta.dirname, '..', '..')

/** The source-only workspace packages this suite drives. */
const sourcePackages = {
  '@proj-airi/inference-transformers': resolve(repo, 'plugins', 'inference-transformers', 'src'),
  '@proj-airi/inference-sdk': resolve(repo, 'packages', 'inference-sdk', 'src'),
  '@proj-airi/onnx-runner': resolve(repo, 'packages', 'onnx-runner', 'src'),
  '@proj-airi/stage-shared': resolve(repo, 'packages', 'stage-shared', 'src'),
}

export default defineConfig({
  // `model-cache/` is served at the dev server root, so a warm-up is a local read.
  publicDir: resolve(import.meta.dirname, 'model-cache'),
  resolve: {
    // Aliased to source for the reason the apps alias them: they are private and
    // source-only, so there is no built artifact. It also keeps them out of the
    // dependency optimizer, which is what breaks the worker — see `optimizeDeps`.
    alias: sourcePackages,
  },
  // Vite discovers the model runtime's bare imports from *inside* the worker, and
  // a late discovery makes it re-optimize and reload the page mid-test, killing
  // the worker that is still loading.
  //
  // The workspace packages must also stay out of the optimizer: a pre-bundled
  // `client.ts` lands in `node_modules/.vite/deps/`, where its
  // `new Worker(new URL('./worker.ts', import.meta.url))` points at a directory
  // that has no worker in it. The worker then fails to load and fires an `error`
  // event with an empty message, and the client's first request hangs.
  optimizeDeps: {
    // Discovery is what causes the reload: any bare import the worker reaches
    // after the page has loaded triggers a re-optimize, and the reload kills the
    // worker that is still starting. Every dependency this graph has is listed
    // here, so nothing is left to discover.
    noDiscovery: true,
    exclude: Object.keys(sourcePackages),
    include: [
      '@huggingface/transformers',
      '@moeru/std',
      'gpuu/webgpu',
      'onnxruntime-web',
    ],
  },
  server: {
    // The worker entry is in another workspace package, so the dev server has to
    // be allowed to read the whole repo.
    fs: {
      allow: [repo],
    },
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    globalSetup: ['./global-setup.ts'],
    // Kept short on purpose: a worker that never answers used to burn five
    // minutes before saying so. With the model cached, a load and a query fit in
    // this budget with room to spare, and a real hang now reports in a minute.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      // The WASM execution provider is the target, not WebGPU: headless Chromium
      // on CI has no adapter, and the wasm path is the one most users end up on.
      instances: [{ browser: 'chromium' }],
    },
  },
})
