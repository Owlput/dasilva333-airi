import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'vite'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDir, '..')
const repoRoot = resolve(packageRoot, '../..')

const allowedTargets = new Set(['web', 'electron-renderer', 'electron-main'])

let outDir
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
  else if (arg === '--targets') {
    const value = process.argv[index + 1]
    if (!value)
      throw new Error('--targets requires a comma-separated list')
    targets = value.split(',').map(target => target.trim()).filter(Boolean)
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

async function buildManifestPackages(root, label) {
  const children = await readdir(root, { withFileTypes: true })
  for (const child of children) {
    if (!child.isDirectory())
      continue

    const packageDir = resolve(root, child.name)
    const files = (await readdir(packageDir)).filter(file => file.endsWith('airi_plugin_manifest.json'))
    for (const file of files) {
      const manifestPath = resolve(packageDir, file)
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      const entrypoints = {}

      for (const target of targets) {
        const sourceEntry = manifest.entrypoints?.[target]
        if (!sourceEntry)
          continue

        const entry = resolve(dirname(manifestPath), sourceEntry)
        if (!existsSync(entry))
          throw new Error(`${label} ${manifest.name} declares missing ${target} entry ${sourceEntry}`)

        const pluginDir = resolve(outDir, manifest.name)
        const isNode = target === 'electron-main'
        console.info(`[runtime-plugins] building ${manifest.name} -> ${target}`)
        await build({
          configFile: false,
          root: repoRoot,
          logLevel: 'warn',
          define: isNode ? undefined : { 'process.env.NODE_ENV': JSON.stringify('production') },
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
        entrypoints[target] = `${target}.mjs`
      }

      if (Object.keys(entrypoints).length === 0)
        continue

      await writeFile(
        resolve(outDir, manifest.name, 'airi_plugin_manifest.json'),
        `${JSON.stringify({ ...manifest, entrypoints }, null, 2)}\n`,
      )
    }
  }
}

async function buildDrivers() {
  const packages = await readdir(resolve(repoRoot, 'packages'), { withFileTypes: true })
  const drivers = []
  for (const child of packages) {
    if (!child.isDirectory() || !child.name.startsWith('model-driver-'))
      continue
    const manifestPath = resolve(repoRoot, 'packages', child.name, 'airi_plugin_manifest.json')
    if (!existsSync(manifestPath))
      continue
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (manifest.sdkKeys?.includes('model-drivers'))
      drivers.push(child.name.slice('model-driver-'.length))
  }

  if (drivers.length === 0)
    throw new Error('No model-driver plugins discovered')

  execFileSync(
    process.execPath,
    [
      resolve(scriptDir, 'build-runtime-driver.mjs'),
      ...drivers.sort(),
      '--out-dir',
      outDir,
      '--targets',
      targets.join(','),
    ],
    { cwd: process.cwd(), stdio: 'inherit' },
  )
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
await buildManifestPackages(resolve(repoRoot, 'plugins'), 'provider plugin')
await buildManifestPackages(resolve(repoRoot, 'packages/multimodal'), 'multimodal plugin')
await buildDrivers()
await writeListing()
