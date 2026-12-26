import process from 'node:process'

import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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

const allowedTargets = new Set(['web', 'electron-renderer', 'electron-main'])

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(packageRoot, '../..')
const artifacts = resolve(packageRoot, 'src/artifacts')

const requested = []
let outDir = artifacts
let includeElectron = false
let targets = []
for (let index = 2; index < process.argv.length; index++) {
  const arg = process.argv[index]
  if (arg === '--out-dir') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--out-dir requires a directory')
    outDir = resolve(process.cwd(), value)
    index += 1
  }
  else if (arg === '--include-electron') {
    includeElectron = true
  }
  else if (arg === '--targets') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--targets requires a comma-separated list')
    targets = value.split(',').map(target => target.trim()).filter(Boolean)
    index += 1
  }
  else {
    requested.push(arg)
  }
}

if (requested.length === 0)
  throw new Error(`Usage: node scripts/build-runtime-driver.mjs <${Object.keys(drivers).join('|')}> [--out-dir <directory>] [--targets ...]`)

if (targets.length === 0)
  targets = includeElectron ? ['web', 'electron-renderer', 'electron-main'] : ['web']

const unknownTarget = targets.find(target => !allowedTargets.has(target))
if (unknownTarget)
  throw new Error(`Unknown target "${unknownTarget}"`)

const plugins = []

for (const driver of requested) {
  const entry = drivers[driver]
  if (!entry)
    throw new Error(`Unknown runtime driver "${driver}"`)

  const bundleName = `runtime-${driver}-driver`
  const pluginDir = resolve(outDir, driver)
  const hasRendererTarget = targets.includes('web') || targets.includes('electron-renderer')
  if (hasRendererTarget) {
    await build({
      configFile: false,
      root: packageRoot,
      logLevel: 'info',
      // These JS files are served as static assets, outside the app's Vite module graph.
      // Vue's esm-bundler build must not leave a bare `process.env.NODE_ENV` for the browser.
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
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
        outDir: pluginDir,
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
  }

  // Desktop's manager runs in the Electron main process. It is a separate
  // artifact from the renderer bundle: the renderer bundle owns Vue and the
  // custom elements, while this one only imports the DOM-free manager.
  if (targets.includes('electron-main')) {
    await build({
      configFile: false,
      root: packageRoot,
      logLevel: 'info',
      build: {
        outDir: pluginDir,
        emptyOutDir: false,
        target: 'node20',
        minify: false,
        lib: {
          entry: resolve(packageRoot, `src/support/runtime-${driver}-manager.entry.ts`),
          formats: ['es'],
          fileName: () => `${bundleName}-manager.mjs`,
        },
        rollupOptions: {
          output: {
            inlineDynamicImports: true,
          },
        },
      },
    })
  }

  if (hasRendererTarget) {
    // Vite extracts SFC styles into a sidecar file. A runtime plugin is imported as one JS URL,
    // so fold that CSS into the module before its entry reads the bootstrap.
    const jsPath = resolve(pluginDir, `${bundleName}.mjs`)
    const cssPath = resolve(pluginDir, `${bundleName}.css`)
    const code = await readFile(jsPath, 'utf-8')
    const css = await readFile(cssPath, 'utf-8')
    await writeFile(jsPath, `globalThis.${entry.cssGlobal} = ${JSON.stringify(css)};\n${code}`)
    await writeFile(
      resolve(pluginDir, `${bundleName}-picker.mjs`),
      `export { pickerTag as default } from './${bundleName}.mjs'\n`,
    )
  }

  const sourceManifest = JSON.parse(
    await readFile(resolve(repoRoot, `packages/model-driver-${driver}/airi_plugin_manifest.json`), 'utf-8'),
  )
  const entrypoints = {}
  for (const target of targets) {
    if (target === 'electron-main')
      entrypoints[target] = `${bundleName}-manager.mjs`
    else
      entrypoints[target] = `${bundleName}.mjs`
  }
  const manifest = {
    ...sourceManifest,
    entrypoints,
  }
  await writeFile(resolve(pluginDir, 'airi_plugin_manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  plugins.push({
    slug: driver,
    manifest,
  })
}

await mkdir(outDir, { recursive: true })
await writeFile(resolve(outDir, 'index.json'), `${JSON.stringify({ plugins }, null, 2)}\n`)
