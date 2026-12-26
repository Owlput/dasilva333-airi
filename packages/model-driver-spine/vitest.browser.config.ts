/**
 * The Spine driver's real-browser visual lane.
 *
 * These suites mount the driver's shipped Vue panels against the contract's `HostServices` in
 * Chromium. It is deliberately a separate config from the Node suite, because it launches a
 * browser and uses the shared UnoCSS rules; `pnpm -F @proj-airi/model-driver-spine test:browser`
 * is the opt-in entry.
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

import { sharedUnoConfig } from '../../uno.config'

// NOTICE: same TS7 gap the app vite configs carry — TypeScript 7 no longer ships the JS
// compiler API that compiler-sfc needs for imported-type resolution, so register the
// full-API TypeScript 6 copy. Without it, any @proj-airi/ui SFC fails the dev transform.
const typescript6Api: unknown = ts6
registerTS(() => typescript6Api as typeof import('typescript'))

const packageRoot = import.meta.dirname
const repo = resolve(packageRoot, '..', '..')
const at = (...parts: string[]) => resolve(repo, 'packages', ...parts)

const visualColorScheme = process.env.VITE_SPINE_COLOR_SCHEME === 'light'
  ? 'light'
  : 'dark'

export default defineConfig({
  root: packageRoot,
  plugins: [
    vue(),
    UnoCSS(mergeConfigs([
      {
        content: {
          // Dev-time transform scanning cannot be trusted for `/@fs/`-served workspace sources
          // outside this server root; list them explicitly, as the handover lane does.
          filesystem: [
            resolve(packageRoot, 'src/**/*.{vue,ts}'),
            resolve(repo, 'packages/ui/src/**/*.{vue,ts}'),
          ],
          pipeline: {
            include: [/\.(?:vue|[jt]sx?)($|\?)/],
          },
        },
        presets: [
          presetIcons({
            scale: 1.2,
            collections: {
              solar: () => JSON.parse(readFileSync(resolve(packageRoot, 'node_modules', '@iconify-json', 'solar', 'icons.json'), 'utf-8')),
            },
          }),
        ],
      },
      sharedUnoConfig(),
    ])),
  ],
  resolve: {
    alias: [
      {
        find: '@proj-airi/stage-renderer-sdk',
        replacement: at('stage-renderer-sdk', 'src'),
      },
      {
        find: '@proj-airi/ui/color',
        replacement: at('ui', 'src/libs/image-rgb.ts'),
      },
      {
        find: '@proj-airi/ui',
        replacement: at('ui', 'src'),
      },
    ],
  },
  server: {
    fs: {
      allow: [repo],
    },
  },
  optimizeDeps: {
    // The panels' bare runtime dependencies must be known before the first page load; late
    // discovery reloads the page mid-test. These are the complete bare imports in this graph.
    noDiscovery: true,
    exclude: [
      '@proj-airi/stage-renderer-sdk',
      '@proj-airi/ui',
      '@proj-airi/ui/color',
    ],
    include: [
      '@vueuse/core',
      // The render lane imports the catalog and the mount: JSZip packs the sample download and
      // the four spine-webgl majors parse its skeleton. All bare, all prebundled for the same
      // reason the panels' dependencies are.
      'jszip',
      '@esotericsoftware/spine-webgl',
      '@esotericsoftware/spine-webgl-4-0',
      '@esotericsoftware/spine-webgl-4-1',
      '@esotericsoftware/spine-webgl-4-2',
      'reka-ui',
      'vue',
      'vue-i18n',
    ],
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 30_000,
    browser: {
      enabled: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          args: ['--enable-unsafe-swiftshader'],
        },
        contextOptions: {
          colorScheme: visualColorScheme,
        },
      }),
      headless: true,
      instances: [
        { browser: 'chromium' },
      ],
    },
  },
})
