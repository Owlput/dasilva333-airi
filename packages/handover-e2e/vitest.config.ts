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

import process from 'node:process'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import ts6 from '@typescript/typescript6'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'

import { playwright } from '@vitest/browser-playwright'
import { mergeConfigs, presetIcons } from 'unocss'
import { defineConfig } from 'vitest/config'
// NOTICE: must be `vue/compiler-sfc` — that is the specifier plugin-vue transforms with; the
// standalone `@vue/compiler-sfc` copy is a separate module instance whose loader a register
// there would not reach.
import { registerTS } from 'vue/compiler-sfc'

// The apps' exact look: every app config merges THIS function's output (stage-web wraps it
// with web fonts; the wrapper never runs here, so no network at config load).
import { sharedUnoConfig } from '../../uno.config'
import {
  clickBrowserTab,
  closeBrowserTab,
  evaluateBrowserTab,
  focusTestPage,
  getFixtures,
  openBrowserTab,
  saveArtifact,
} from './src/support/commands'

// NOTICE: same TS7 gap the app vite configs carry — TypeScript 7 no longer ships the
// JS compiler API compiler-sfc needs for imported-type resolution, so register the
// full-API TypeScript 6 copy. Without it, an @proj-airi/ui SFC (`interface ButtonProps
// extends PrimitiveProps`) fails dev transform with the unresolved-base-type error.
const ts6Compat: unknown = ts6
registerTS(() => ts6Compat as typeof import('typescript'))

const repo = resolve(import.meta.dirname, '..', '..')
const at = (...parts: string[]) => resolve(repo, 'packages', ...parts)

// NOTICE: order matters — vite alias matches by prefix, so every longer key must precede
// the package-root alias it would otherwise fall under.
const alias = [
  // The ControlStrip component graph reads stage-ui's app build metadata.
  // The app's Vite config supplies these virtual modules; the test lane needs a fixture.
  {
    find: '~build/time',
    replacement: at('handover-e2e', 'src', 'support', 'build-info-fixture.ts'),
  },
  {
    find: '~build/git',
    replacement: at('handover-e2e', 'src', 'support', 'build-info-fixture.ts'),
  },
  {
    find: '~build/package',
    replacement: at('handover-e2e', 'src', 'support', 'build-info-fixture.ts'),
  },
  // The manager is the built artifact (the pilot's whole claim); everything else in the
  // driver resolves as source, exactly like the app's renderer half does after bundling.
  {
    find: '@proj-airi/model-driver-live2d/manager',
    replacement: at('model-driver-live2d', 'dist', 'manager.js'),
  },
  {
    find: '@proj-airi/plugin-sdk/plugin-host/web',
    replacement: at('plugin-sdk', 'src', 'plugin-host', 'runtimes', 'web', 'index.ts'),
  },
  {
    find: '@proj-airi/plugin-sdk/plugin-host',
    replacement: at('plugin-sdk', 'src', 'plugin-host', 'index.ts'),
  },
  {
    find: '@proj-airi/stage-renderer-sdk/testing',
    replacement: at('stage-renderer-sdk', 'src', 'host', 'testing'),
  },
  {
    find: '@proj-airi/inference-sdk',
    replacement: at('inference-sdk', 'src'),
  },
  {
    find: '@proj-airi/multimodal-audio-capture',
    replacement: at('multimodal', 'audio-capture', 'src'),
  },
  {
    find: '@proj-airi/platform',
    replacement: at('platform', 'src'),
  },
  {
    find: '@proj-airi/model-driver-live2d',
    replacement: at('model-driver-live2d', 'src'),
  },
  // The VRMA door (`@proj-airi/model-driver-vrm/vrma`) must resolve the way the app's
  // alias does: into package source. The vrma-generation suite imports the bare
  // specifier on purpose — that resolution IS part of what it pins.
  {
    find: '@proj-airi/model-driver-vrm',
    replacement: at('model-driver-vrm', 'src'),
  },
  {
    find: '@proj-airi/plugin-protocol',
    replacement: at('plugin-protocol', 'src'),
  },
  {
    find: '@proj-airi/plugin-sdk',
    replacement: at('plugin-sdk', 'src'),
  },
  {
    find: '@proj-airi/stage-renderer-sdk',
    replacement: at('stage-renderer-sdk', 'src'),
  },
  {
    find: '@proj-airi/stage-ui',
    replacement: at('stage-ui', 'src'),
  },
  // The bundled provider lane (stage-web's `plugin-bundled-records.ts`) evaluates the
  // inference plugin graph; these aliases match inference-e2e. NOTICE:
  // `@proj-airi/inference-kokoro` is deliberately NOT aliased: its exports map
  // (`./models` → `./src/kokoro/models.ts`) does not follow the `src/<subpath>` shape
  // a prefix alias reproduces. Bare, pnpm resolves it through the exports map to
  // the same `src/*.ts` files.
  {
    find: '@proj-airi/inference-needle',
    replacement: resolve(repo, 'plugins', 'inference-needle', 'src'),
  },
  {
    find: '@proj-airi/inference-onnxruntime',
    replacement: resolve(repo, 'plugins', 'inference-onnxruntime', 'src'),
  },
  {
    find: '@proj-airi/inference-transformers',
    replacement: resolve(repo, 'plugins', 'inference-transformers', 'src'),
  },
  {
    find: '@proj-airi/inference-web-llm',
    replacement: resolve(repo, 'plugins', 'inference-web-llm', 'src'),
  },
  {
    find: '@proj-airi/inference-web-rwkv',
    replacement: resolve(repo, 'plugins', 'inference-web-rwkv', 'src'),
  },
  {
    find: '@proj-airi/vad',
    replacement: at('vad', 'src'),
  },
  {
    find: '@proj-airi/worker-sdk',
    replacement: at('worker-sdk', 'src'),
  },
  {
    find: '@proj-airi/stage-shared',
    replacement: at('stage-shared', 'src'),
  },
]

const workspaceIds = [
  '@proj-airi/inference-sdk',
  '@proj-airi/inference-kokoro',
  '@proj-airi/inference-needle',
  '@proj-airi/inference-onnxruntime',
  '@proj-airi/inference-transformers',
  '@proj-airi/inference-web-llm',
  '@proj-airi/inference-web-rwkv',
  '@proj-airi/model-driver-live2d',
  '@proj-airi/model-driver-vrm',
  '@proj-airi/multimodal-audio-capture',
  '@proj-airi/platform',
  '@proj-airi/plugin-protocol',
  '@proj-airi/plugin-sdk',
  '@proj-airi/stage-renderer-sdk',
  '@proj-airi/stage-ui',
  '@proj-airi/stage-shared',
  '@proj-airi/vad',
  '@proj-airi/worker-sdk',
]

// The lane boots dark by default because the app follows the OS color scheme (the root UnoCSS config's
// `dark:` variants ride the media query). A light artifact run opts in through the Vite-exposed env var;
// the panel test suffixes its screenshot names with the chosen scheme.
const visualColorScheme = process.env.VITE_HANDOVER_COLOR_SCHEME === 'light'
  ? 'light'
  : 'dark'

export default defineConfig({
  // The driver-discovery suite imports stage-web's shipped records, whose runtime assets are
  // generated into the app's public directory. Fixtures still come from the node fixture server.
  publicDir: resolve(repo, 'apps', 'stage-web', 'public'),
  // The Live2D mount is a real `.vue` file: the driver's own production component.
  plugins: [
    // NOTICE: stage-pages SFCs carry unplugin-vue-router `<route lang="yaml">` blocks;
    // the app's router plugin consumes them. The lane hosts pages on a bare Vue root, so
    // the route virtual-modules are stubbed to an empty default — metadata the tests
    // never read, and nothing else about the SFC changes.
    {
      // NOTICE: the route block arrives as `?vue&type=route&index=0&lang.yaml`, and
      // plugin-vue re-derives its raw YAML in its own transform — so the stub must run
      // `post`, after plugin-vue, to win the final module text.
      name: 'handover-stub-route-blocks',
      enforce: 'post',
      transform: (code: string, id: string) => (id.includes('type=route')
        ? 'export default {}'
        : undefined),
    },
    vue(),
    // NOTICE: a bare `presetWind3()` serves almost nothing for this module graph —
    // the chromatic palette, variant-group transformer, shortcuts, keyframe theme
    // and content pipeline all live in the shared root config. Point the solar
    // collection at the workspace copy FIRST, so `i-solar:*` rules answer where
    // external package loaders cannot resolve here.
    UnoCSS(mergeConfigs([
      {
        content: {
          // Dev-time transform scanning cannot be trusted for `/@fs/`-served workspace sources
          // outside this server root (the census that exposed this: 5 rules served, none of them
          // utilities). An explicit filesystem list is the deterministic form of exactly what
          // the apps' watchers cover by being rooted where the sources live.
          filesystem: [
            resolve(repo, 'packages/handover-e2e/src/**/*.test.ts'),
            resolve(repo, 'packages/ui/src/**/*.{vue,ts}'),
            resolve(repo, 'packages/platform/src/**/*.{vue,ts}'),
            resolve(repo, 'packages/stage-ui/src/**/*.{vue,ts}'),
            resolve(repo, 'packages/model-driver-vrm/src/**/*.{vue,ts}'),
            resolve(repo, 'packages/model-driver-live2d/src/**/*.{vue,ts}'),
          ],
          pipeline: {
            // Root-relative source globs cannot speak about `/@fs/…` module ids; the regex
            // form keeps dev-time extraction of every served `.vue`/`.ts` module certain.
            include: [/\.(?:vue|[jt]sx?)($|\?)/],
          },
        },
        presets: [
          presetIcons({
            scale: 1.2,
            collections: {
              solar: () => JSON.parse(readFileSync(resolve(import.meta.dirname, 'node_modules', '@iconify-json', 'solar', 'icons.json'), 'utf-8')),
            },
          }),
        ],
      },
      sharedUnoConfig(),
    ])),
  ],
  resolve: { alias, dedupe: ['vue', 'vue-router'] },
  server: {
    // The suites import workspace sources outside this package's root.
    fs: {
      allow: [repo],
    },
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
      // The web-host storage lane imports the app's real unstorage mount; the idb-keyval loader the app hands
      // the driver must be optimizer-known as well, or `noDiscovery` leaves the first IndexedDB read unresolved.
      'unstorage',
      'idb-keyval',
      'vue',
      'vue-i18n',
      // The eventa trio, the inference-e2e lesson verbatim: `@moeru/eventa` reaches
      // picomatch, which is CommonJS — served raw, its `module.exports` has no `default`
      // export and the import throws. The plugin-sdk transport runs on eventa.
      '@moeru/eventa',
      '@moeru/std',
      'picomatch',
      // The real provider catalogues (bundled lane): every bare import the two
      // first-party provider packages and their inference-plugin graph reach at module
      // evaluation. Workers are lazy (registered as data), so nothing heavy below
      // `@huggingface/transformers` or `@mlc-ai/web-llm` is on this list on purpose.
      '@date-fns/utc',
      '@xsai/generate-text',
      '@xsai/model',
      '@xsai/utils-chat',
      '@xsai-ext/providers/create',
      '@xsai-ext/providers/special/create',
      '@xsai-ext/providers/utils',
      'async-mutex',
      'aws4fetch',
      'date-fns',
      // The devtools UI lane mounts the shipped page: `@proj-airi/ui` resolves to source,
      // so its bare runtime deps must be optimizer-known before the first page load.
      'reka-ui',
      '@vueuse/core',
      'pinia',
      'vue-sonner',
      // The ControlStrip harness pulls the stage-ui settings store graph; this CJS
      // helper reaches the browser raw unless it is owned by the optimizer.
      'extend',
      'localforage',
      'debug',
      // The VRM mount lane: three-vrm ships CJS (needs pre-bundling), the view module
      // deep-imports the GLTFLoader example, and the animation plugin rides the mount graph.
      'three',
      'three/examples/jsm/loaders/GLTFLoader.js',
      '@pixiv/three-vrm',
      '@pixiv/three-vrm-animation',
      'es-toolkit',
      'es-toolkit/promise',
      'is-network-error',
      // The store graph stays out of this lane: the VRM driver is isolated and its
      // e2e calls the door directly, so no app-side store is ever evaluated here.
      'nanoid',
      'ofetch',
      'uncrypto',
      'unspeech',
      'uuid',
    ],
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    globalSetup: ['./global-setup.ts'],
    // The suite clock: network work lives elsewhere (`assets` stages fixture downloads;
    // globalSetup only reads local bytes). Measured warm: slowest test is the VRoid-VRM
    // render at ~1.4s, the live2d mount walk at ~0.4s; cold runs add first Vite transforms
    // but stay far below these caps. An un-staged asset fails boot instead.
    testTimeout: 60_000,
    hookTimeout: 30_000,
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
        // The app follows OS preference (the root config's `dark:` variants ride the media query),
        // so the lane asks for dark by default; VITE_HANDOVER_COLOR_SCHEME=light opts into the other.
        contextOptions: {
          colorScheme: visualColorScheme,
        },
      }),
      headless: true,
      instances: [
        { browser: 'chromium' },
      ],
      commands: { getFixtures, saveArtifact, openBrowserTab, clickBrowserTab, evaluateBrowserTab, focusTestPage, closeBrowserTab },
    },
  },
})
