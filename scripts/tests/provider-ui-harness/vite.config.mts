/**
 * The Vite side of the mocked host: compiles the real `@proj-airi/stage-ui` and
 * `stage-pages` sources for Playwright and serves the on-disk model cache. Routing, i18n,
 * stores and platform mocks live in `src/host/main.ts`.
 *
 * - workspace packages stay un-pre-bundled: a pre-bundled `new Worker(new URL(...))`
 *   rewrite points at a directory with no worker and the first request hangs (see
 *   `apps/stage-web/vite.config.ts`)
 * - `@proj-airi/i18n` is aliased to source: its export map points at a `dist/` build
 * - the model cache is `publicDir`: `run.mts` redirects model requests to `/<host>/<path>`,
 *   keeping the bytes on the browser's HTTP stack instead of the CDP pipe
 */
import { fileURLToPath } from 'node:url'

import Vue from '@vitejs/plugin-vue'
import Unocss from 'unocss/vite'
import Info from 'unplugin-info/vite'
import Yaml from 'unplugin-yaml/vite'

import { defineConfig } from 'vite'

const harness = fileURLToPath(new URL('.', import.meta.url))
const repo = fileURLToPath(new URL('../../..', import.meta.url))

/** Packages that must be served from source rather than pre-bundled. */
const workspacePackages = [
  '@proj-airi/i18n',
  '@proj-airi/inference-kokoro',
  '@proj-airi/inference-needle',
  '@proj-airi/inference-onnxruntime',
  '@proj-airi/inference-sdk',
  '@proj-airi/inference-transformers',
  '@proj-airi/inference-web-llm',
  '@proj-airi/inference-web-rwkv',
  '@proj-airi/pipelines-audio',
  '@proj-airi/provider-local',
  '@proj-airi/provider-online',
  '@proj-airi/stage-layouts',
  '@proj-airi/stage-pages',
  '@proj-airi/stage-renderer-sdk',
  '@proj-airi/stage-shared',
  '@proj-airi/stage-ui',
  '@proj-airi/ui',
  '@proj-airi/ui-transitions',
  '@proj-airi/vad',
  '@proj-airi/worker-sdk',
]

export default defineConfig({
  root: harness,
  // Model weights are fetched by a worker from `https://huggingface.co/...`; the
  // router in `run.mts` redirects each of those onto this directory.
  publicDir: `${repo}packages/inference-e2e/model-cache`,
  resolve: {
    alias: {
      // The host imports the real route components by path, which the package's
      // export map does not cover.
      '@stage-pages': `${repo}packages/stage-pages/src`,
      '@proj-airi/i18n': `${repo}packages/i18n/src`,
      // The package's export map turns `components/<dir>` into `src/components/<dir>.ts`,
      // so a directory import only resolves when the package root is the source directory.
      // Nothing else is aliased; a prefix alias would break other subpaths.
      '@proj-airi/stage-ui': `${repo}packages/stage-ui/src`,
    },
  },
  server: {
    // Every source file the page imports lives outside this directory.
    fs: {
      allow: [repo],
    },
    // The redirect target is a cross-origin request from the page's point of view,
    // so the static response has to allow it.
    headers: { 'access-control-allow-origin': '*' },
  },
  optimizeDeps: {
    exclude: workspacePackages,
    include: [
      // The Kokoro engine is only reached mid-run; a dependency discovered that late
      // makes Vite reload the page, which the speech scenario sees as no audio. Name
      // them here so the optimizer has them before the first page load.
      '@huggingface/transformers',
      'kokoro-js',
      'onnxruntime-web',
      '@moeru/eventa',
      '@vueuse/core',
      'ofetch',
      'pinia',
      'unstorage',
      'valibot',
      'vue',
      'vue-i18n',
      'vue-router',
      'zod',
    ],
    // `wlipsync` ships a top-level await; esbuild's default browser target predates it,
    // so the bundle fails in the dependency optimizer before our code runs.
    esbuildOptions: { target: 'esnext' },
  },
  plugins: [
    Info(),
    Yaml(),
    Vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag: string) => tag.startsWith('Tres') && tag !== 'TresCanvas',
        },
      },
    }),
    Unocss({ configFile: `${harness}uno.config.ts` }),
  ],
})
