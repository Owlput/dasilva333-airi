#!/usr/bin/env node

/**
 * Enforces the multimodal dependency direction.
 *
 * - Application/shared packages import only `@proj-airi/multimodal-sdk` among
 *   multimodal packages. They may not import, re-export or declare a dependency
 *   on a capture/input implementation package. Production discovery lives in
 *   each package's target manifest; the stage-ui Vitest fixture keeps a test-only
 *   record module. Feature code may not import an implementation.
 * - Implementation packages may import/depend on only the SDK among `@proj-airi/*`
 *   packages. Each implementation's manifest declares its target entry modules.
 * - The SDK may use `@proj-airi/plugin-sdk` for discovery but has no dependency
 *   on (or import of) an implementation package. It owns the contracts, ports,
 *   registry and thin application facades.
 *
 * Usage:
 *   node scripts/audit-multimodal-dependencies.mjs          # exit 1 on violation
 *   node scripts/audit-multimodal-dependencies.mjs --list   # list every hit
 *   pnpm audit:multimodal-dependencies
 */

/* eslint-disable no-console */

import process from 'node:process'

import { readdir, readFile } from 'node:fs/promises'
import { dirname, relative, resolve, sep } from 'node:path'

const ROOT = process.cwd()
const WORKSPACE_ROOTS = [
  'apps',
  'packages',
  'plugins',
  'integrations',
  'examples',
  'docs',
]
const IGNORED_DIRS = new Set([
  '.git',
  '.cache',
  '.turbo',
  '.vite',
  '.output',
  'coverage',
  'dist',
  'mate-engine',
  'node_modules',
  'out',
])
const SOURCE_FILE = /\.(?:ts|tsx|vue|mts|cts|js|mjs|cjs|jsx)$/
const SDK = '@proj-airi/multimodal-sdk'
const SDK_PLATFORM = '@proj-airi/plugin-sdk'
const MULTIMODAL_ROOT = 'packages/multimodal/'
const SDK_DIR = `${MULTIMODAL_ROOT}multimodal-sdk`
const PLUGIN_RECORD_FILE = /multimodal-plugin-records\.ts$/
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
]

const violations = []
function violation(file, rule, detail, line) {
  violations.push({
    file,
    rule,
    detail,
    ...(line
      ? { line }
      : {}),
  })
}

async function walk(dir, files) {
  let entries
  try {
    entries = await readdir(resolve(ROOT, dir), { withFileTypes: true })
  }
  catch (error) {
    if (error.code === 'ENOENT')
      return
    throw error
  }

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name))
        continue
      await walk(`${dir}/${entry.name}`, files)
    }
    else if (entry.isFile()) {
      files.push(`${dir}/${entry.name}`)
    }
  }
}

function normalize(path) {
  return path.split(sep).join('/')
}

function hasDependency(manifest, name) {
  return DEPENDENCY_FIELDS.some(field => Object.hasOwn(manifest[field] ?? {}, name))
}

function packageImportSpecifier(source) {
  // Covers `import x from`, `import 'x'`, `export ... from`, `import('x')`
  // and `require('x')` while leaving ordinary string literals alone.
  const pattern = /(?:^|[^\w$])(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"]+)['"]/gm
  const found = []
  for (const match of source.matchAll(pattern))
    found.push({ specifier: match[1], line: source.slice(0, match.index).split('\n').length })
  return found
}

const allFiles = []
for (const root of WORKSPACE_ROOTS)
  await walk(root, allFiles)

const packages = []
for (const file of allFiles) {
  if (!file.endsWith('/package.json'))
    continue
  const manifest = JSON.parse(await readFile(resolve(ROOT, file), 'utf8'))
  packages.push({
    file,
    dir: dirname(file),
    manifest,
    name: manifest.name,
  })
}

const sdk = packages.find(pkg => pkg.name === SDK && pkg.dir === SDK_DIR)
if (!sdk)
  violation(`${SDK_DIR}/package.json`, 'sdk-package', `could not find ${SDK}`)

const multimodalPackages = packages.filter(pkg => pkg.dir.startsWith(MULTIMODAL_ROOT))
const implementationPackages = multimodalPackages.filter(pkg =>
  pkg.dir !== SDK_DIR && !pkg.dir.split('/').at(-1).endsWith('-e2e'),
)
const implementationNames = new Set(implementationPackages.map(pkg => pkg.name))
const implementationDirs = new Set(implementationPackages.map(pkg => pkg.dir))
for (const pkg of implementationPackages) {
  if (!pkg.manifest.dependencies?.[SDK])
    violation(pkg.file, 'missing-sdk-dependency', `${pkg.name} must depend on ${SDK}`)
}

for (const pkg of packages) {
  // End-to-end harnesses are test-only consumers outside the application/shared
  // boundary (the source scan below skips them too). They compose the real
  // implementation packages to exercise the contract, rather than shipping them.
  if (pkg.dir.split('/').at(-1).endsWith('-e2e'))
    continue

  for (const field of DEPENDENCY_FIELDS) {
    for (const dependency of Object.keys(pkg.manifest[field] ?? {})) {
      if (!dependency.startsWith('@proj-airi/'))
        continue

      if (pkg === sdk) {
        if (dependency !== SDK_PLATFORM)
          violation(pkg.file, 'sdk-workspace-edge', `${field}.${dependency}`)
      }
      else if (pkg.dir.startsWith(MULTIMODAL_ROOT)) {
        if (implementationNames.has(pkg.name) && dependency !== SDK)
          violation(pkg.file, 'implementation-workspace-edge', `${field}.${dependency}`)
      }
      else if ((dependency.startsWith('@proj-airi/multimodal-') || implementationNames.has(dependency)) && dependency !== SDK) {
        violation(pkg.file, 'app-implementation-edge', `${field}.${dependency}`)
      }
    }
  }
}

const appSourceFiles = []
const sdkSourceFiles = []
const implementationSourceFiles = []
const sdkImporters = new Map()
const referencedImplementations = new Set()

for (const file of allFiles) {
  if (!SOURCE_FILE.test(file))
    continue

  const pkg = packages
    .filter(candidate => file.startsWith(`${candidate.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0]
  if (!pkg)
    continue
  if (pkg.dir.split('/').at(-1).endsWith('-e2e'))
    continue

  const isSdk = pkg === sdk
  const isImplementation = implementationNames.has(pkg.name)
  const isPluginRecordFile = PLUGIN_RECORD_FILE.test(file)
  if (isSdk)
    sdkSourceFiles.push(file)
  else if (isImplementation)
    implementationSourceFiles.push(file)
  else
    appSourceFiles.push(file)

  const source = await readFile(resolve(ROOT, file), 'utf8')
  for (const { specifier, line } of packageImportSpecifier(source)) {
    const targetPkg = packages
      .filter(candidate => candidate.name && (specifier === candidate.name || specifier.startsWith(`${candidate.name}/`)))
      .sort((a, b) => b.name.length - a.name.length)[0]
    const relativeTarget = specifier.startsWith('.')
      ? normalize(relative(ROOT, resolve(ROOT, dirname(file), specifier)))
      : undefined
    const targetImplementationDir = relativeTarget && [...implementationDirs].find(dir => relativeTarget === dir || relativeTarget.startsWith(`${dir}/`))
    const targetImplementation = targetPkg?.dir.startsWith(MULTIMODAL_ROOT) && targetPkg.name !== SDK
      ? targetPkg.dir
      : targetImplementationDir

    if (isPluginRecordFile && targetImplementation)
      referencedImplementations.add(targetImplementation)

    if (isSdk) {
      const isSdkPlatform = specifier === SDK_PLATFORM || specifier.startsWith(`${SDK_PLATFORM}/`)
      if (specifier.startsWith('@proj-airi/') && !isSdkPlatform)
        violation(file, 'sdk-workspace-import', specifier, line)
      else if (relativeTarget && relativeTarget !== SDK_DIR && !relativeTarget.startsWith(`${SDK_DIR}/`))
        violation(file, 'sdk-relative-import', specifier, line)
      continue
    }

    if (isImplementation) {
      if (specifier.startsWith('@proj-airi/') && specifier !== SDK && !specifier.startsWith(`${SDK}/`))
        violation(file, 'implementation-workspace-import', specifier, line)
      else if (relativeTarget && relativeTarget !== pkg.dir && !relativeTarget.startsWith(`${pkg.dir}/`))
        violation(file, 'implementation-relative-import', specifier, line)
      continue
    }

    if (!isPluginRecordFile && targetPkg && targetPkg.dir.startsWith(MULTIMODAL_ROOT) && targetPkg.name !== SDK)
      violation(file, 'app-implementation-import', specifier, line)
    else if (!isPluginRecordFile && targetImplementationDir)
      violation(file, 'app-implementation-relative-import', specifier, line)

    if (targetPkg?.name === SDK) {
      const files = sdkImporters.get(pkg) ?? new Set()
      files.add(file)
      sdkImporters.set(pkg, files)
    }
  }
}

for (const pkg of implementationPackages) {
  try {
    const manifest = JSON.parse(await readFile(resolve(ROOT, pkg.dir, 'airi_plugin_manifest.json'), 'utf8'))
    const entries = Object.values(manifest.entrypoints ?? {}).filter(entry => typeof entry === 'string')
    if (entries.length > 0)
      referencedImplementations.add(pkg.dir)
  }
  catch {
    // A package without a target manifest is reported by the check below.
  }

  if (!referencedImplementations.has(pkg.dir))
    violation(pkg.file, 'implementation-without-plugin-record', `no multimodal manifest (or test record) loads ${pkg.name}`)
}

for (const [pkg, files] of sdkImporters) {
  if (!hasDependency(pkg.manifest, SDK))
    violation(pkg.file, 'undeclared-sdk-dependency', `${SDK} imported by ${files.size} file(s)`)
}

if (violations.length === 0) {
  console.log(`multimodal-dependencies: ok (${implementationPackages.length} implementations, ${sdkSourceFiles.length} SDK source files, ${appSourceFiles.length} app/shared source files)`)
  process.exit(0)
}

const byFile = new Map()
for (const hit of violations) {
  byFile.set(hit.file, [
    ...(byFile.get(hit.file) ?? []),
    hit,
  ])
}

const listing = process.argv.includes('--list')
console.error(`multimodal-dependencies: ${violations.length} violation(s) in ${byFile.size} file(s)\n`)
for (const [file, hits] of [
  ...byFile.entries(),
].sort(([a], [b]) => a.localeCompare(b))) {
  console.error(`  ${file}  (${hits.length})`)
  if (!listing)
    continue
  for (const hit of hits)
    console.error(`    ${hit.line ?? '-'}: ${hit.rule} ${hit.detail}`)
}

console.error('\nDependency direction:')
console.error('  apps/shared -> @proj-airi/multimodal-sdk')
console.error('  capture/input implementations -> @proj-airi/multimodal-sdk')
console.error('  SDK -> @proj-airi/plugin-sdk (platform only), never a capture/input implementation')
console.error('Implementation packages are loaded by plugin-SDK records from multimodal-plugin-records.ts files.')
process.exit(1)
