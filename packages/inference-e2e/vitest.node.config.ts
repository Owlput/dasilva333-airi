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
 *   (`@proj-airi/inference-sdk/node-model-cache`) instead of routed at a browser;
 * - `src/support/engine.ts` and `src/support/fixtures.ts`, unchanged.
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
    // One engine factors its model stage into a browser-free module (the
    // attention guard's CLIP embedding, novelty and zero-shot salience), and the
    // Node suite drives that module directly rather than re-implementing it. The
    // alias is the same source-resolution the browser config already uses; the
    // package's `exports` entry is what makes tsc agree.
    alias: {
      '@proj-airi/inference-transformers': resolve(repo, 'plugins', 'inference-transformers', 'src'),
      '@proj-airi/onnx-runner': resolve(repo, 'packages', 'onnx-runner', 'src'),
    },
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
