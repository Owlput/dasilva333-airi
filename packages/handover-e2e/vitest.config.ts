/**
 * The handover browser lane (plan `docs/design-plugin-sdk-handover.md` §10.7, the part a
 * Playwright run can actually own).
 *
 * The Node suites already prove the platform's chains end to end; what they cannot do is
 * EXECUTE the real artifacts the way a real origin does: a provider plugin fetched and
 * dynamically imported over HTTP (stage-web's served lane, P5), and the Live2D driver
 * running its mount against a real WebGL context with a real Cubism core. That is this
 * package's whole subject.
 *
 * Deliberately NOT in the root vitest config, exactly like `inference-e2e`: this drives a
 * real browser and is run on purpose (`pnpm -F @proj-airi/handover-e2e test`).
 *
 * The aliases follow the inference-e2e precedent — workspace packages map to their `src`,
 * which keeps the dependency optimizer out of packages whose module graphs the tests must
 * control. ONE exception carries weight: `model-driver-live2d/manager` points at
 * `dist/manager.js`, so the drivers lane executes the SAME built artifact the Electron main
 * process imports, not a source twin.
 */

import { resolve } from 'node:path'

import vue from '@vitejs/plugin-vue'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

import { getFixtures } from './src/support/commands'

const repo = resolve(import.meta.dirname, '..', '..')
const at = (...parts: string[]) => resolve(repo, 'packages', ...parts)

// NOTICE: order matters — vite alias matches by prefix, so every longer key must precede
// the package-root alias it would otherwise fall under.
const alias = [
  // The manager is the built artifact (the pilot's whole claim); everything else in the
  // driver resolves as source, exactly like the app's renderer half does after bundling.
  { find: '@proj-airi/model-driver-live2d/manager', replacement: at('model-driver-live2d', 'dist', 'manager.js') },
  { find: '@proj-airi/plugin-sdk/plugin-host/web', replacement: at('plugin-sdk', 'src', 'plugin-host', 'runtimes', 'web', 'index.ts') },
  { find: '@proj-airi/plugin-sdk/plugin-host', replacement: at('plugin-sdk', 'src', 'plugin-host', 'index.ts') },
  { find: '@proj-airi/stage-renderer-sdk/testing', replacement: at('stage-renderer-sdk', 'src', 'host', 'testing') },
  { find: '@proj-airi/inference-sdk', replacement: at('inference-sdk', 'src') },
  { find: '@proj-airi/model-driver-live2d', replacement: at('model-driver-live2d', 'src') },
  { find: '@proj-airi/plugin-protocol', replacement: at('plugin-protocol', 'src') },
  { find: '@proj-airi/plugin-sdk', replacement: at('plugin-sdk', 'src') },
  { find: '@proj-airi/stage-renderer-sdk', replacement: at('stage-renderer-sdk', 'src') },
  { find: '@proj-airi/stage-ui', replacement: at('stage-ui', 'src') },
]

const workspaceIds = [
  '@proj-airi/inference-sdk',
  '@proj-airi/model-driver-live2d',
  '@proj-airi/plugin-protocol',
  '@proj-airi/plugin-sdk',
  '@proj-airi/stage-renderer-sdk',
  '@proj-airi/stage-ui',
]

export default defineConfig({
  // Nothing is served from disk here; fixtures come from the node fixture server.
  publicDir: false,
  // The Live2D mount is a real `.vue` file: the driver's own production component.
  plugins: [vue()],
  resolve: { alias },
  server: {
    // The suites import workspace sources outside this package's root.
    fs: { allow: [repo] },
  },
  optimizeDeps: {
    noDiscovery: true,
    exclude: [...workspaceIds, '@proj-airi/model-driver-live2d/manager'],
    // Anything bare in the browser graph must be listed (the inference-e2e lesson: late
    // discovery reloads the page mid-test and kills the module under test). This is the
    // Live2D mount graph (pixi 6 + the cubism4 wrapper + jszip), the mount frame's Vue,
    // and the grammar validator.
    include: [
      '@pixi/app',
      '@pixi/core',
      '@pixi/extensions',
      '@pixi/text',
      '@pixi/ticker',
      'jszip',
      'pixi-filters',
      'pixi-live2d-display/cubism4',
      'valibot',
      'vue',
      'vue-i18n',
      // The eventa trio, the inference-e2e lesson verbatim: `@moeru/eventa` reaches
      // picomatch, which is CommonJS — served raw, its `module.exports` has no `default`
      // export and the import throws. The plugin-sdk transport runs on eventa.
      '@moeru/eventa',
      '@moeru/std',
      'picomatch',
    ],
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    globalSetup: ['./global-setup.ts'],
    // A cold run downloads ~3 MB of fixtures; a warm run is seconds. The load of a real
    // Cubism model on SwiftShader is the slowest legitimate step, and it still fits here.
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // One page at a time: the Live2D suite relies on the process-wide session singleton,
    // and the providers suite on page-global module-map semantics.
    fileParallelism: false,
    browser: {
      enabled: true,
      provider: playwright({
        launchOptions: {
          // The full Chromium binary (the inference-e2e finding). NOTICE:
          // `--enable-unsafe-swiftshader` is what lets WebGL fall back to the software
          // renderer in headless mode — without it, recent Chromium refuses the context
          // outright and the pixi renderer reports a MOUNT_ERROR.
          channel: 'chromium',
          args: ['--enable-unsafe-swiftshader'],
        },
      }),
      headless: true,
      instances: [{ browser: 'chromium' }],
      commands: { getFixtures },
    },
  },
})
