/**
 * The UI package's real-browser lane.
 *
 * These suites mount the shipped SFCs in Chromium with the shared UnoCSS rules. It is a separate
 * opt-in config because it launches a browser: `pnpm -F @proj-airi/ui test:browser`.
 */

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
// full-API TypeScript 6 copy. Without it, a UI SFC that extends an imported interface fails.
const typescript6Api: unknown = ts6
registerTS(() => typescript6Api as typeof import('typescript'))

const packageRoot = import.meta.dirname
const repo = resolve(packageRoot, '..', '..')

export default defineConfig({
  root: packageRoot,
  plugins: [
    vue(),
    UnoCSS(mergeConfigs([
      {
        content: {
          // Dev-time transform scanning cannot be trusted for dependency-served workspace
          // sources outside this server root; list the UI sources explicitly.
          filesystem: [
            resolve(packageRoot, 'src/**/*.{vue,ts}'),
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
  server: {
    fs: {
      allow: [repo],
    },
  },
  optimizeDeps: {
    // The test graph's bare runtime dependencies must be known before the first page load;
    // late discovery reloads the page mid-test.
    noDiscovery: true,
    include: [
      '@vueuse/core',
      '@vueuse/motion',
      '@shikijs/rehype',
      'dompurify',
      'reka-ui',
      'rehype-katex',
      'rehype-stringify',
      'remark-breaks',
      'remark-math',
      'remark-parse',
      'remark-rehype',
      'shiki',
      'unified',
      'vue',
    ],
  },
  test: {
    include: ['src/**/*.browser.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
        },
        contextOptions: {
          colorScheme: 'light',
        },
      }),
      instances: [
        { browser: 'chromium' },
      ],
    },
  },
})
