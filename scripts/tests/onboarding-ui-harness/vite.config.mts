/**
 * The Vite side of the mocked host: compiles the real `@proj-airi/stage-ui` sources for
 * Playwright. i18n, stores, platform and the panel itself live in `src/host/main.ts`.
 *
 * - workspace packages stay un-pre-bundled: a pre-bundled `new Worker(new URL(...))`
 *   rewrite points at a directory with no worker and the first request hangs (see
 *   `apps/stage-web/vite.config.ts`)
 * - `@proj-airi/i18n` is aliased to source: its export map points at a `dist/` build
 * - the panel's own `import.meta.glob` over `plugins/provider-.../src/artistry` resolves
 *   against the source file, so the real artistry drivers are offered by the real site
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
  '@proj-airi/ccc',
  '@proj-airi/electron-vueuse',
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
  '@proj-airi/stage-ui-live2d',
  '@proj-airi/stage-ui-spine',
  '@proj-airi/stage-ui-three',
  '@proj-airi/ui',
  '@proj-airi/ui-transitions',
  '@proj-airi/vad',
  '@proj-airi/worker-sdk',
]

export default defineConfig({
  root: harness,
  resolve: {
    alias: {
      '@proj-airi/i18n': `${repo}packages/i18n/src`,
      // The package's export map turns `components/<dir>` into `src/components/<dir>.ts`,
      // so only the package root is aliased; nothing else is, so other subpaths resolve.
      '@proj-airi/stage-ui': `${repo}packages/stage-ui/src`,
    },
  },
  server: {
    // Every source file the panel imports lives outside this directory.
    fs: {
      allow: [repo],
    },
  },
  optimizeDeps: {
    exclude: workspacePackages,
    include: [
      // Discovered mid-run, a dependency makes Vite reload the page; name the ones a
      // later step reaches so the optimizer has them before the first load.
      '@moeru/eventa',
      '@vueuse/core',
      '@vueuse/motion',
      'nanoid',
      'ofetch',
      'pinia',
      'reka-ui',
      'unstorage',
      'valibot',
      'vue',
      'vue-i18n',
      'vue-sonner',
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
