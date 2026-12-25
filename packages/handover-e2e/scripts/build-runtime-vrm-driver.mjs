import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'

import { mergeConfigs, presetIcons } from 'unocss'
import { build } from 'vite'

// eslint-disable-next-line no-restricted-syntax -- Node 26's native TypeScript loader needs this explicit extension.
import { sharedUnoConfig } from '../../../uno.config.ts'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(packageRoot, '../..')
const artifacts = resolve(packageRoot, 'src/artifacts')

await build({
  configFile: false,
  root: packageRoot,
  logLevel: 'info',
  plugins: [
    vue(),
    UnoCSS(mergeConfigs([
      {
        content: {
          // The real VRM mount and panels import @proj-airi/ui components. Generate every
          // utility those views use at bundle time, instead of borrowing the host sheet.
          filesystem: [
            resolve(repoRoot, 'packages/model-driver-vrm/src/**/*.{vue,ts}'),
            resolve(repoRoot, 'packages/ui/src/**/*.{vue,ts}'),
          ],
          pipeline: {
            include: [/\.(?:vue|[jt]sx?)($|\?)/],
          },
        },
      },
      {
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
  build: {
    outDir: artifacts,
    emptyOutDir: false,
    target: 'esnext',
    minify: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    lib: {
      entry: resolve(packageRoot, 'src/support/runtime-vrm-driver.entry.ts'),
      formats: ['es'],
      fileName: () => 'runtime-vrm-driver.mjs',
      cssFileName: 'runtime-vrm-driver',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
})

// Vite extracts SFC styles into a sidecar file. A runtime plugin is imported as one JS URL,
// so fold that CSS into the module before its entry reads the bootstrap.
const jsPath = resolve(artifacts, 'runtime-vrm-driver.mjs')
const cssPath = resolve(artifacts, 'runtime-vrm-driver.css')
const code = await readFile(jsPath, 'utf-8')
const css = await readFile(cssPath, 'utf-8')
await writeFile(jsPath, `globalThis.__RUNTIME_VRM_SFC_CSS__ = ${JSON.stringify(css)};\n${code}`)
