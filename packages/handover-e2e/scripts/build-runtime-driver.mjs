import process from 'node:process'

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

const drivers = {
  vrm: { cssGlobal: '__RUNTIME_VRM_SFC_CSS__' },
  live2d: { cssGlobal: '__RUNTIME_LIVE2D_SFC_CSS__' },
  spine: { cssGlobal: '__RUNTIME_SPINE_SFC_CSS__' },
  mmd: { cssGlobal: '__RUNTIME_MMD_SFC_CSS__' },
}

const requested = process.argv.slice(2)
if (requested.length === 0)
  throw new Error(`Usage: node scripts/build-runtime-driver.mjs <${Object.keys(drivers).join('|')}>`)

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(packageRoot, '../..')
const artifacts = resolve(packageRoot, 'src/artifacts')

for (const driver of requested) {
  const entry = drivers[driver]
  if (!entry)
    throw new Error(`Unknown runtime driver "${driver}"`)

  const bundleName = `runtime-${driver}-driver`
  await build({
    configFile: false,
    root: packageRoot,
    logLevel: 'info',
    plugins: [
      vue(),
      UnoCSS(mergeConfigs([
        {
          content: {
            // The real mount and panels import @proj-airi/ui components. Generate every
            // utility those views use at bundle time, instead of borrowing the host sheet.
            filesystem: [
              resolve(repoRoot, `packages/model-driver-${driver}/src/**/*.{vue,ts}`),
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
        entry: resolve(packageRoot, `src/support/runtime-${driver}-driver.entry.ts`),
        formats: ['es'],
        fileName: () => `${bundleName}.mjs`,
        cssFileName: bundleName,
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
  const jsPath = resolve(artifacts, `${bundleName}.mjs`)
  const cssPath = resolve(artifacts, `${bundleName}.css`)
  const code = await readFile(jsPath, 'utf-8')
  const css = await readFile(cssPath, 'utf-8')
  await writeFile(jsPath, `globalThis.${entry.cssGlobal} = ${JSON.stringify(css)};\n${code}`)
}
