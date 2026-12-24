#!/usr/bin/env node
/**
 * Architecture guards for the stage-driver migration (plan §8.5).
 *
 * Each guard protects an invariant, and every one asserts three things, because a source scan that only greps is
 * a scan that quietly rots:
 *
 *   1. **no file outside the allowlist matches the pattern** — the rule itself;
 *   2. **the allowlist only shrinks** — every entry must still match its pattern. An entry whose file no longer
 *      contains it has been fixed and must be deleted from the list, in the same change that fixed it. A
 *      permanently allowed entry would hide a new violation in the same file;
 *   3. **the patterns live in exactly one file** — `legacy-patterns.json`, which is the single exempt path, so a
 *      guard cannot fail on its own pattern list.
 *
 * Two guards are behavioural rather than textual, and they are asserted where they can be executed instead:
 *
 *   - the main bundle assertion is `scripts/assert-main-dom-free.mjs` (Phase 1);
 *   - "no speech frame travels as a cue" is `packages/stage-renderer-sdk/src/host/transport.test.ts` (Phase 2),
 *     which drives a real broker and a real frame bus. The source half of it — that no production file invents a
 *     `speech-frame` cue kind — is checked here.
 *
 * Usage:
 *
 *   node scripts/assert-model-driver-guards.mjs            # check (CI)
 *   node scripts/assert-model-driver-guards.mjs --update   # regenerate the allowlist from the tree
 *
 * `--update` is for the moment a Phase 2 allowlist is frozen, and for the change that *fixes* a violation so the
 * entry can be removed. It never invents new patterns: those are hand-written in the JSON, with the phase they
 * land in.
 */
import process from 'node:process'

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const CONFIG = resolve(HERE, 'architecture-guards', 'legacy-patterns.json')
const SCAN_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.vue',
  '.js',
  '.mjs',
  '.cjs',
]
const SKIP_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'dist-lite',
  'out',
  '.git',
  'coverage',
  '.turbo',
  'mate-engine',
])
/** Build outputs and generated catalogs are not source. */
const SKIP_FILES = new Set(['legacy-patterns.json'])

const update = process.argv.includes('--update')

const config = JSON.parse(readFileSync(CONFIG, 'utf8'))
const guards = config.guards
/**
 * Tests are not shipped code, and a fixture that constructs a card is not a writer.
 *
 * Guards 1–5 are about what an embedding surface imports or reads; a suite importing a renderer store harms
 * nothing, and a suite's literal `{ displayModelId: 'x' }` is a fixture, not a write. Scanning them would have put
 * a dozen test paths in the allowlist and hidden the one production write that matters. The behavioural guards
 * (speech transport, broker) are their own suites, so nothing is lost by excluding them here.
 */
const skipTestFiles = config.skipTestFiles ?? true
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/

function walk(directory, files = []) {
  for (const entry of readdirSync(directory)) {
    if (SKIP_DIRECTORIES.has(entry))
      continue
    if (skipTestFiles && TEST_FILE.test(entry))
      continue
    const path = join(directory, entry)
    const stats = statSync(path)
    if (stats.isDirectory()) {
      walk(path, files)
      continue
    }
    if (!SCAN_EXTENSIONS.some(extension => entry.endsWith(extension)))
      continue
    files.push(path)
  }
  return files
}

function toRepoPath(path) {
  return relative(ROOT, path).split(sep).join('/')
}

function isExempt(repoPath) {
  // This script and the patterns file are the guard itself; a guard that contained its own patterns would fail its
  // own scan, which is why the data file is the only exempt path.
  return repoPath === 'scripts/architecture-guards/legacy-patterns.json'
    || repoPath === 'scripts/assert-model-driver-guards.mjs'
}

const files = [
  ...walk(resolve(ROOT, 'packages')),
  ...walk(resolve(ROOT, 'apps')),
]

/**
 * Real model drivers are the RFC 0002 packages that register the `model-drivers` SDK key. A package name
 * containing "driver" is not enough: `model-driver-lipsync` and `model-driver-magic-live2d` are documented
 * name collisions, not avatar-format drivers.
 */
function discoverModelDrivers() {
  const packagesRoot = resolve(ROOT, 'packages')
  const drivers = []
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory())
      continue
    const directory = join(packagesRoot, entry.name)
    const pluginManifestPath = join(directory, 'airi_plugin_manifest.json')
    const packageManifestPath = join(directory, 'package.json')
    if (!existsSync(pluginManifestPath) || !existsSync(packageManifestPath))
      continue
    const pluginManifest = JSON.parse(readFileSync(pluginManifestPath, 'utf8'))
    if (!Array.isArray(pluginManifest.sdkKeys) || !pluginManifest.sdkKeys.includes('model-drivers'))
      continue
    const packageManifest = JSON.parse(readFileSync(packageManifestPath, 'utf8'))
    if (typeof packageManifest.name === 'string')
      drivers.push({ directory: entry.name, name: packageManifest.name })
  }
  return drivers
}

const modelDrivers = discoverModelDrivers()
const modelDriverNames = modelDrivers.map(driver => driver.name)
const modelDriverNameSet = new Set(modelDriverNames)
const modelDriverDirectories = new Set(modelDrivers.map(driver => `packages/${driver.directory}`))
const WORKSPACE_PACKAGE_ROOTS = ['packages', 'plugins', 'integrations', 'examples', 'docs']
  .filter(root => existsSync(resolve(ROOT, root)))

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const driverNamesPattern = modelDriverNames.map(escapeRegExp).join('|')
const driverImportPattern = `(?:from\\s*|import\\s*\\(\\s*|import\\s*|require\\s*\\(\\s*)['"]((?:${driverNamesPattern})(?:/[^'"]*)?)['"]`
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
const legacyRendererPackageNames = new Set(config.legacyRendererPackages ?? [])
const legacyRendererManifestRoots = [...new Set([...WORKSPACE_PACKAGE_ROOTS, 'apps'])]
const legacyRendererSourceRoots = [...new Set([...WORKSPACE_PACKAGE_ROOTS, 'apps', 'scripts'])]
const legacyRendererDirectories = new Map(
  [...legacyRendererPackageNames].map(name => [
    resolve(ROOT, 'packages', name.replace('@proj-airi/', '')),
    name,
  ]),
)
const legacyRendererSourceExtensions = new Set([...SCAN_EXTENSIONS, '.mts', '.cts'])
const legacyRendererImportPattern = /(?:from\s*|import\s*\(\s*|import\s*|require\s*\(\s*|require\.resolve\s*\(\s*|import\.meta\.resolve\s*\(\s*)['"]([^'"]+)['"]/g

/** Test harnesses are not host packages; their whole job is to compose drivers. Keep the exception explicit. */
const driverTestHarnesses = config.driverTestHarnesses ?? []

function isDriverTestHarness(repoPath) {
  return driverTestHarnesses.some(directory => repoPath === directory || repoPath.startsWith(`${directory}/`))
}

function packageManifests(roots = WORKSPACE_PACKAGE_ROOTS) {
  const manifests = []
  function collect(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name))
          collect(join(directory, entry.name))
        continue
      }
      if (entry.name === 'package.json')
        manifests.push(join(directory, entry.name))
    }
  }
  for (const root of roots)
    collect(resolve(ROOT, root))
  return manifests
}

const dependencyFiles = WORKSPACE_PACKAGE_ROOTS.flatMap(root => walk(resolve(ROOT, root)))

/** All workspace packages, including applications, are dependency targets of a model driver. */
const workspacePackageRecords = packageManifests([...WORKSPACE_PACKAGE_ROOTS, 'apps'])
  .map((file) => {
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof manifest.name !== 'string')
      return undefined
    return {
      file,
      repoPath: toRepoPath(file),
      name: manifest.name,
      directory: dirname(file),
      manifest,
    }
  })
  .filter(Boolean)
const workspacePackageNames = new Set(workspacePackageRecords.map(record => record.name))
const workspacePackageNamesByLength = [...workspacePackageNames].sort((a, b) => b.length - a.length)
const workspacePackageDirectories = [...workspacePackageRecords].sort((a, b) => b.directory.length - a.directory.length)
const ALLOWED_DRIVER_WORKSPACE_DEPENDENCY = /^@proj-airi\/(?:ui|[^/]+-sdk)$/

function workspacePackageOfSpecifier(specifier) {
  for (const name of workspacePackageNamesByLength) {
    if (specifier === name || specifier.startsWith(`${name}/`))
      return name
  }
}

function workspacePackageAtPath(path) {
  const absolute = resolve(path)
  for (const record of workspacePackageDirectories) {
    if (absolute === record.directory || absolute.startsWith(`${record.directory}${sep}`))
      return record.name
  }
}

function walkLegacyRendererSources(directory, files = []) {
  for (const entry of readdirSync(directory)) {
    if (SKIP_DIRECTORIES.has(entry))
      continue
    const path = join(directory, entry)
    const stats = statSync(path)
    if (stats.isDirectory()) {
      walkLegacyRendererSources(path, files)
      continue
    }
    if (![...legacyRendererSourceExtensions].some(extension => entry.endsWith(extension)))
      continue
    files.push(path)
  }
  return files
}

const legacyRendererSourceFiles = legacyRendererSourceRoots
  .filter(root => existsSync(resolve(ROOT, root)))
  .flatMap(root => walkLegacyRendererSources(resolve(ROOT, root)))

function legacyRendererPackageAtPath(path) {
  const absolute = resolve(path)
  for (const [directory, name] of legacyRendererDirectories) {
    if (absolute === directory || absolute.startsWith(`${directory}${sep}`))
      return name
  }
}

function legacyRendererPackageOfSpecifier(specifier) {
  for (const name of legacyRendererPackageNames) {
    if (specifier === name || specifier.startsWith(`${name}/`))
      return name
  }
}

function inspectLegacyRendererBoundary() {
  const violationsByPath = new Map()

  function addViolation(repoPath, line, text) {
    const entry = violationsByPath.get(repoPath) ?? { path: repoPath, hits: [] }
    if (entry.hits.length < 5)
      entry.hits.push({ line, text })
    violationsByPath.set(repoPath, entry)
  }

  for (const file of packageManifests(legacyRendererManifestRoots)) {
    const repoPath = toRepoPath(file)
    const source = readFileSync(file, 'utf8')
    const manifest = JSON.parse(source)
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        if (!legacyRendererPackageNames.has(name))
          continue
        const index = source.indexOf(`"${name}"`)
        addViolation(repoPath, index < 0 ? 1 : source.slice(0, index).split('\n').length, `${field}: ${name}`)
      }
    }
  }

  for (const file of legacyRendererSourceFiles) {
    const source = readFileSync(file, 'utf8')
    const currentPackage = legacyRendererPackageAtPath(file)
    const expression = new RegExp(legacyRendererImportPattern.source, 'g')
    let match
    while ((match = expression.exec(source)) !== null) {
      const specifier = match[1]
      const targetPackage = legacyRendererPackageOfSpecifier(specifier)
        ?? (specifier.startsWith('.')
          ? legacyRendererPackageAtPath(resolve(dirname(file), specifier.split(/[?#]/)[0]))
          : undefined)
      if (!targetPackage || targetPackage === currentPackage)
        continue
      const line = source.slice(0, match.index).split('\n').length
      addViolation(toRepoPath(file), line, match[0])
    }
  }

  return {
    violations: [...violationsByPath.values()],
    stale: [],
  }
}

function inspectModelDriverDependencyDirection(guard) {
  const allowed = new Set(guard.allow ?? [])
  const usedAllowed = new Set()
  const violationsByPath = new Map()

  function addViolation(repoPath, line, text) {
    const entry = violationsByPath.get(repoPath) ?? { path: repoPath, hits: [] }
    if (entry.hits.length < 5)
      entry.hits.push({ line, text })
    violationsByPath.set(repoPath, entry)
  }

  for (const file of packageManifests()) {
    const repoPath = toRepoPath(file)
    if (isDriverTestHarness(repoPath))
      continue
    const source = readFileSync(file, 'utf8')
    const manifest = JSON.parse(source)
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        if (!modelDriverNameSet.has(name))
          continue
        const edge = `${repoPath} -> ${name}`
        if (allowed.has(edge)) {
          usedAllowed.add(edge)
          continue
        }
        const index = source.indexOf(`"${name}"`)
        addViolation(repoPath, index < 0 ? 1 : source.slice(0, index).split('\n').length, `${field}: ${name}`)
      }
    }
  }

  for (const file of dependencyFiles) {
    const repoPath = toRepoPath(file)
    if (isDriverTestHarness(repoPath))
      continue
    if ([...modelDriverDirectories].some(directory => repoPath.startsWith(`${directory}/`)))
      continue
    const source = readFileSync(file, 'utf8')
    const expression = new RegExp(driverImportPattern, 'gm')
    let match
    while ((match = expression.exec(source)) !== null) {
      const edge = `${repoPath} -> ${match[1]}`
      if (allowed.has(edge)) {
        usedAllowed.add(edge)
        continue
      }
      const line = source.slice(0, match.index).split('\n').length
      addViolation(repoPath, line, match[0])
    }
  }

  return {
    violations: [...violationsByPath.values()],
    stale: [...allowed].filter(edge => !usedAllowed.has(edge)),
  }
}

/**
 * A model driver is a leaf of the workspace graph: it may consume the SDK contract, shared UI and SDK packages, but
 * not a host package or another driver. Check manifests and source imports, because an undeclared import is still a
 * dependency edge even when pnpm happens to resolve it through the workspace.
 */
function inspectDriverWorkspaceDependencies() {
  const violationsByPath = new Map()

  function addViolation(repoPath, line, text) {
    const entry = violationsByPath.get(repoPath) ?? { path: repoPath, hits: [] }
    if (entry.hits.length < 5)
      entry.hits.push({ line, text })
    violationsByPath.set(repoPath, entry)
  }

  for (const driver of modelDrivers) {
    const record = workspacePackageRecords.find(candidate => candidate.name === driver.name)
    if (!record)
      continue

    const manifestSource = readFileSync(record.file, 'utf8')
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, version] of Object.entries(record.manifest[field] ?? {})) {
        const isWorkspaceDependency = workspacePackageNames.has(name) || String(version).startsWith('workspace:')
        if (!isWorkspaceDependency || name === driver.name || ALLOWED_DRIVER_WORKSPACE_DEPENDENCY.test(name))
          continue
        const index = manifestSource.indexOf(`"${name}"`)
        addViolation(record.repoPath, index < 0 ? 1 : manifestSource.slice(0, index).split('\n').length, `${field}: ${name}`)
      }
    }

    for (const file of walk(record.directory)) {
      const source = readFileSync(file, 'utf8')
      const expression = new RegExp(legacyRendererImportPattern.source, 'g')
      let match
      while ((match = expression.exec(source)) !== null) {
        const specifier = match[1]
        const targetPackage = workspacePackageOfSpecifier(specifier)
          ?? (specifier.startsWith('.')
            ? workspacePackageAtPath(resolve(dirname(file), specifier.split(/[?#]/)[0]))
            : undefined)
        if (!targetPackage || targetPackage === driver.name || ALLOWED_DRIVER_WORKSPACE_DEPENDENCY.test(targetPackage))
          continue
        addViolation(toRepoPath(file), source.slice(0, match.index).split('\n').length, match[0])
      }
    }
  }

  return {
    violations: [...violationsByPath.values()],
    stale: [],
  }
}

function matches(file, pattern) {
  const source = readFileSync(file, 'utf8')
  const expression = new RegExp(pattern, 'gm')
  const hits = []
  let match
  while ((match = expression.exec(source)) !== null) {
    const line = source.slice(0, match.index).split('\n').length
    hits.push({ line, text: match[0] })
    if (hits.length > 200)
      break
  }
  return hits
}

if (update) {
  for (const guard of guards) {
    if (guard.kind === 'driver-dependency-direction' || guard.kind === 'driver-workspace-dependencies' || guard.kind === 'legacy-renderer-boundary')
      continue
    const found = []
    for (const file of files) {
      const repoPath = toRepoPath(file)
      if (isExempt(repoPath) || SKIP_FILES.has(repoPath.split('/').pop()))
        continue
      if (matches(file, guard.pattern).length > 0)
        found.push(repoPath)
    }
    guard.allow = found.sort()
  }
  config.generatedAt = new Date().toISOString().slice(0, 10)
  writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`)
  console.info(`Wrote the allowlist for ${guards.length} guard(s) to ${toRepoPath(CONFIG)}`)
  process.exit(0)
}

let failures = 0
const report = []

for (const guard of guards) {
  if (guard.kind === 'legacy-renderer-boundary') {
    const { violations, stale } = inspectLegacyRendererBoundary()
    if (violations.length > 0 || stale.length > 0) {
      failures += 1
      report.push({ guard, violations, stale })
    }
    else {
      console.info(`ok   ${guard.id}: 0 allowlisted, no imports or dependencies`)
    }
    continue
  }

  if (guard.kind === 'driver-dependency-direction') {
    const { violations, stale } = inspectModelDriverDependencyDirection(guard)
    if (violations.length > 0 || stale.length > 0) {
      failures += 1
      report.push({ guard, violations, stale })
    }
    else {
      console.info(`ok   ${guard.id}: ${guard.allow?.length ?? 0} allowlisted, no new matches`)
    }
    continue
  }

  if (guard.kind === 'driver-workspace-dependencies') {
    const { violations, stale } = inspectDriverWorkspaceDependencies()
    if (violations.length > 0 || stale.length > 0) {
      failures += 1
      report.push({ guard, violations, stale })
    }
    else {
      console.info(`ok   ${guard.id}: no disallowed workspace dependencies or imports`)
    }
    continue
  }

  const allowed = new Set(guard.allow ?? [])
  const violations = []

  for (const file of files) {
    const repoPath = toRepoPath(file)
    if (isExempt(repoPath) || allowed.has(repoPath))
      continue
    const hits = matches(file, guard.pattern)
    if (hits.length > 0) {
      violations.push({
        path: repoPath,
        hits: hits.slice(0, 5),
      })
    }
  }

  // The shrinking rule: an allowlisted file that no longer matches must be removed from the list.
  const stale = []
  for (const path of allowed) {
    const absolute = resolve(ROOT, path)
    let exists = true
    try {
      statSync(absolute)
    }
    catch {
      exists = false
    }
    if (!exists || matches(absolute, guard.pattern).length === 0)
      stale.push(path)
  }

  if (violations.length > 0 || stale.length > 0) {
    failures += 1
    report.push({ guard, violations, stale })
  }
  else {
    console.info(`ok   ${guard.id}: ${allowed.size} allowlisted, no new matches`)
  }
}

if (failures > 0) {
  console.error(`\n${failures} guard(s) failed:\n`)
  for (const entry of report) {
    console.error(`guard ${entry.guard.id} (${entry.guard.pattern}) — ${entry.guard.why}`)
    for (const violation of entry.violations) {
      console.error(`  new match: ${violation.path}`)
      for (const hit of violation.hits)
        console.error(`    :${hit.line}  ${hit.text}`)
    }
    for (const path of entry.stale)
      console.error(`  stale allowlist entry (remove it from the JSON): ${path}`)
    console.error('')
  }
  console.error('See packages/stage-renderer-sdk/IMPLEMENTATION_PLAN.md §8.5.')
  process.exit(1)
}

console.info(`\n${guards.length} guard(s) passed; scanned ${files.length} source file(s).`)
