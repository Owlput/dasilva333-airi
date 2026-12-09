/**
 * The Node half of the harness: the same models, the same disk cache, no browser.
 *
 * `vitest.config.ts` drives a real Chromium because that is the only place the
 * shipping stack exists — a `Worker`, WebGPU, Cache Storage, OPFS. This config
 * runs the part of an engine that needs none of those: `@huggingface/transformers`
 * on `onnxruntime-node`. That is what a machine with no browser can run, and it
 * pins the *model* half of an engine — the weights, the dtype choice, the
 * numerics — without paying for a Chromium launch, a per-origin cache reset and
 * an ephemeral profile's storage quota.
 *
 * What the two modes share is everything that is not engine-spawning:
 *
 * - `global-setup.ts`, which reports what the cache holds;
 * - `model-cache/`, installed into transformers as its custom cache
 *   (`./support/disk-model-cache`) instead of routed at a browser;
 * - `src/support/provider.ts` and `src/support/fixtures.ts`, unchanged.
 *
 * The globs are disjoint — `*.browser.test.ts` and `*.node.test.ts` — so neither
 * mode collects the other's files, and `test` keeps meaning exactly what it meant
 * before this config existed.
 */

import { resolve } from 'node:path'

import { defineConfig } from 'vitest/config'

const repo = resolve(import.meta.dirname, '..', '..')

export default defineConfig({
  resolve: {
    // A Node run is a *host*, and a host binds one runtime entry per build: this
    // is the binding that says "onnxruntime-node" instead of the browser's
    // `?url` artifacts. The providers import `@proj-airi/onnx-runner` and never
    // learn which entry answered, which is the whole point of the seam. `find:
    // /…$/` keeps the match exact so the sibling `./node-device` entry — the
    // provider policy this lane also reads — is not rewritten into a subpath of
    // the runtime.
    alias: [
      // The binding: a provider writes `@proj-airi/onnx-runner` and this lane
      // answers with the Node package, so no provider learns which half ran. The
      // host's own import of the Node package is aliased for the same reason the
      // other source-only packages are.
      { find: /^@proj-airi\/onnx-runner$/, replacement: resolve(repo, 'packages', 'onnx-runner-node', 'src', 'index.ts') },
      { find: /^@proj-airi\/onnx-runner-node$/, replacement: resolve(repo, 'packages', 'onnx-runner-node', 'src', 'index.ts') },
      // The provider policy stays in the browser package: it imports no runtime,
      // and both halves of the lane read it from one place.
      { find: /^@proj-airi\/onnx-runner\/node-device$/, replacement: resolve(repo, 'packages', 'onnx-runner', 'src', 'node-device.ts') },
      // Two engine packages whose model stages are browser-free, so their real
      // modules (not copies of them) run here.
      { find: '@proj-airi/inference-onnxruntime', replacement: resolve(repo, 'plugins', 'inference-onnxruntime', 'src') },
      { find: '@proj-airi/inference-transformers', replacement: resolve(repo, 'plugins', 'inference-transformers', 'src') },
    ],
  },
  test: {
    include: ['src/**/*.node.test.ts'],
    globalSetup: ['./global-setup.ts'],
    // A cold run downloads weights and a model load is seconds, not milliseconds.
    // The budget matches the browser config on purpose: the two modes should fail
    // for the same reasons, at the same point, rather than one papering over a
    // slow path with a looser timeout.
    testTimeout: 900_000,
    hookTimeout: 900_000,
    // One file at a time: the models are hundreds of megabytes and the disk cache
    // is shared, so two workers would each hold a copy and race the same download.
    fileParallelism: false,
    setupFiles: ['./src/support/node-setup.ts'],
  },
})
