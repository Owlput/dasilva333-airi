import process from 'node:process'

import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'

import { mergeConfigs, presetIcons } from 'unocss'
import { build } from 'vite'

// eslint-disable-next-line no-restricted-syntax -- Node 26's native TypeScript loader needs this explicit extension.
import { sharedUnoConfig } from '../../../uno.config.ts'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDir, '..')
const repoRoot = resolve(packageRoot, '../..')

const allowedTargets = new Set(['web', 'electron-renderer', 'electron-main'])
const generatedDirectoryNames = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  'public',
  'resources',
  'artifacts',
  '.git',
  '.turbo',
  '.vitest',
  '.output',
  '.cache',
])
const ignoredRepoPath = 'apps/stage-mate/mate-engine'

let outDir
let targets = []
let only = null
let discoveryRoot = repoRoot
for (let index = 2; index < process.argv.length; index++) {
  const arg = process.argv[index]
  if (arg === '--out-dir') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--out-dir requires a directory')
    outDir = resolve(process.cwd(), value)
    index += 1
  }
  else if (arg === '--targets') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--targets requires a comma-separated list')
    targets = value.split(',').map(target => target.trim()).filter(Boolean)
    index += 1
  }
  else if (arg === '--only') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--only requires a comma-separated list of manifest names')
    only = new Set(value.split(',').map(name => name.trim()).filter(Boolean))
    index += 1
  }
  else if (arg === '--root') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--root requires a directory')
    discoveryRoot = resolve(process.cwd(), value)
    index += 1
  }
  else {
    throw new Error(`Unknown argument "${arg}"`)
  }
}

if (!outDir || targets.length === 0)
  throw new Error('Usage: node scripts/build-runtime-plugins.mjs --out-dir <directory> --targets <target,target>')

const unknownTarget = targets.find(target => !allowedTargets.has(target))
if (unknownTarget)
  throw new Error(`Unknown target "${unknownTarget}"`)

const nodeExternal = new Set(['electron', ...builtinModules, ...builtinModules.map(name => `node:${name}`)])

/**
 * Manifests live beside their package. Walk the workspace like a package
 * manager would, not a hand-maintained list of “plugin categories”.
 */
async function findManifestFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const found = entries
    .filter(entry => entry.isFile() && entry.name === 'airi_plugin_manifest.json')
    .map(entry => resolve(directory, entry.name))

  for (const entry of entries) {
    if (!entry.isDirectory() || generatedDirectoryNames.has(entry.name) || entry.name.startsWith('.'))
      continue
    const child = resolve(directory, entry.name)
    if (relative(repoRoot, child).replaceAll('\\', '/') === ignoredRepoPath)
      continue
    found.push(...await findManifestFiles(child))
  }
  return found.sort()
}

function cssFromBuild(result) {
  const outputs = Array.isArray(result) ? result : [result]
  let css = ''
  for (const output of outputs) {
    if (!output || typeof output !== 'object' || !Array.isArray(output.output))
      continue
    for (const item of output.output) {
      if (item.type === 'asset' && item.fileName.endsWith('.css'))
        css += typeof item.source === 'string' ? item.source : new TextDecoder().decode(item.source)
    }
  }
  return css
}

async function buildManifest(manifestPath, manifest) {
  const manifestDir = dirname(manifestPath)
  const pluginDir = resolve(outDir, manifest.name)
  const entrypoints = {}

  for (const target of targets) {
    const sourceEntry = manifest.entrypoints?.[target]
    if (!sourceEntry)
      continue

    const entry = resolve(manifestDir, sourceEntry)
    if (!existsSync(entry))
      throw new Error(`${manifest.name} declares missing ${target} entry ${sourceEntry}`)

    const source = await readFile(entry, 'utf-8')
    // A runtime plugin that imports Vue components owns a small UI bundle.
    // This is detected from the entry's own imports, not from its package name.
    const hasUi = source.includes('virtual:uno.css') || /\bimport\b[^\n]*['"][^'"]+\.vue['"]/.test(source)
    const isNode = target === 'electron-main'

    console.info(`[runtime-plugins] building ${manifest.name} -> ${target}`)
    const result = await build({
      configFile: false,
      root: repoRoot,
      // Every bundle is imported by URL from its own `/runtime-plugins/<name>/` directory.
      // The default `/` base turns Vite's worker/WAV URLs into `/assets/...`, which the app
      // resolves against its own root (index.html) instead of this plugin's assets/.
      base: './',
      logLevel: 'warn',
      define: isNode ? undefined : { 'process.env.NODE_ENV': JSON.stringify('production') },
      plugins: hasUi
        ? [
            vue(),
            UnoCSS(mergeConfigs([
              {
                content: {
                  filesystem: [
                    resolve(manifestDir, 'src/**/*.{vue,ts}'),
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
          ]
        : undefined,
      // Match the app's worker mode: iife workers inline their dependency
      // graphs (including onnxruntime's wasm), duplicating gigabytes.
      worker: {
        format: 'es',
        rollupOptions: {
          output: {
            inlineDynamicImports: false,
          },
        },
      },
      build: {
        outDir: pluginDir,
        emptyOutDir: false,
        target: isNode ? 'node20' : 'esnext',
        minify: false,
        cssCodeSplit: false,
        // Wasm assets must stay as files, not become base64 in a worker
        // bundle: inlining turned a ~200 MB provider artifact into gigabytes.
        assetsInlineLimit: 0,
        rollupOptions: {
          input: entry,
          preserveEntrySignatures: 'strict',
          external: isNode ? id => nodeExternal.has(id) : undefined,
          output: {
            entryFileNames: `${target}.mjs`,
            chunkFileNames: 'assets/[name]-[hash].mjs',
            assetFileNames: 'assets/[name]-[hash][extname]',
            inlineDynamicImports: false,
          },
        },
      },
    })

    // Vite extracts a UI entry's SFC/UnoCSS styles into a sibling asset. A
    // runtime plugin is imported by its module URL, so carry those styles on
    // the module's own generic global instead of a document-level stylesheet.
    const css = cssFromBuild(result)
    if (css) {
      const jsPath = resolve(pluginDir, `${target}.mjs`)
      const code = await readFile(jsPath, 'utf-8')
      await writeFile(jsPath, `globalThis.__AIRI_RUNTIME_SFC_CSS__ = ${JSON.stringify(css)};\n${code}`)
    }

    entrypoints[target] = `${target}.mjs`
  }

  await writeFile(
    resolve(pluginDir, 'airi_plugin_manifest.json'),
    `${JSON.stringify({ ...manifest, entrypoints }, null, 2)}\n`,
  )
  return Object.keys(entrypoints).length > 0
}

async function writeListing() {
  const plugins = []
  for (const entry of await readdir(outDir, { withFileTypes: true })) {
    if (!entry.isDirectory())
      continue
    const manifestPath = resolve(outDir, entry.name, 'airi_plugin_manifest.json')
    if (!existsSync(manifestPath))
      continue
    plugins.push({
      slug: entry.name,
      manifest: JSON.parse(await readFile(manifestPath, 'utf8')),
    })
  }
  plugins.sort((left, right) => left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0)
  await writeFile(resolve(outDir, 'index.json'), `${JSON.stringify({ plugins }, null, 2)}\n`)
}

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

const built = new Set()
for (const manifestPath of await findManifestFiles(discoveryRoot)) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (only && !only.has(manifest.name))
    continue
  if (!targets.some(target => manifest.entrypoints?.[target]))
    continue
  if (built.has(manifest.name))
    throw new Error(`Duplicate runtime plugin name "${manifest.name}"`)
  if (await buildManifest(manifestPath, manifest))
    built.add(manifest.name)
}

const missing = only ? [...only].filter(name => !built.has(name)) : []
if (missing.length > 0)
  throw new Error(`No matching runtime plugin manifest found for: ${missing.join(', ')}`)

await writeListing()
