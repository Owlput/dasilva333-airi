#!/usr/bin/env node

/**
 * Fails when app code names a provider or imports an inference package.
 *
 * Checks `packages/stage-ui/src`, `packages/stage-pages/src` and `apps/<app>/src` for:
 *
 * - an import of `@proj-airi/inference-*`, `provider-*`, `@xsai-transformers/*`,
 *   `@huggingface/transformers`, `onnxruntime-*` or `kokoro-js` (inference-sdk is allowed)
 * - a quoted provider id, read from `defineProvider({ id })` **or** from an artistry driver
 *   module, whose file name is the id it is addressed by
 *
 * Exempt: `*.test.ts`. Providers reach the app as plugins
 * (`@proj-airi/inference-sdk/provider-plugin`, `plugins/provider-<scope>/src/artistry`), so
 * no source file needs to name one.
 *
 * Usage:
 *   node scripts/audit-provider-agnostic.mjs          # exit 1 on a violation
 *   node scripts/audit-provider-agnostic.mjs --list   # one line per hit
 *   pnpm audit:provider-agnostic
 */

/* eslint-disable no-console */

import process from 'node:process'

import { readdir, readFile } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'

const ROOT = process.cwd()

/** Directories that hold application decisions. */
const APP_ROOTS = [
  'packages/stage-ui/src',
  'packages/stage-pages/src',
  'apps/stage-web/src',
  'apps/stage-pocket/src',
  'apps/stage-tamagotchi/src',
]

/** Where provider ids are declared, and therefore where they may be named. */
const DEFINITION_ROOTS = [
  'plugins/provider-local/src/providers',
  'plugins/provider-online/src/providers',
]

/**
 * Where artistry drivers live. A driver answers to its *file name* (`artistryDriverId`),
 * so the module that declares one has named a provider just as surely as `defineProvider`
 * does. Harvesting these keeps the audit from going quiet about a whole vendor surface.
 */
const ARTISTRY_ROOTS = [
  'plugins/provider-local/src/artistry',
  'plugins/provider-online/src/artistry',
]

/** The only inference package app code may name. */
const ALLOWED_SPECIFIER = /^@proj-airi\/inference-sdk(?:\/|$)/
const OFFENDING_SPECIFIER = /^(?:@proj-airi\/(?:inference|provider)-|@xsai-transformers\/|@huggingface\/transformers|onnxruntime-|kokoro-js)/

const SOURCE_FILE = /\.(?:ts|vue|mts|js)$/

/** Tests may pin one provider's behaviour. Everything else ships. */
const EXEMPT = [/\.test\.ts$/]

function isExempt(file) {
  return EXEMPT.some(pattern => typeof pattern === 'string'
    ? file === pattern
    : pattern.test(file))
}

async function walk(directory) {
  const entries = await readdir(join(ROOT, directory), { withFileTypes: true, recursive: true })
  return entries
    .filter(entry => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map(entry => relative(ROOT, join(entry.parentPath, entry.name)).split(sep).join('/'))
}

/** Every provider id the shipped definitions declare. */
async function providerIds() {
  const ids = new Map()
  for (const root of DEFINITION_ROOTS) {
    for (const file of await walk(root)) {
      if (!file.endsWith('index.ts'))
        continue
      const source = await readFile(join(ROOT, file), 'utf8')
      // The call site is generic (`defineProvider<TConfig>`); the bare import at the
      // top of the file is not, so anchoring on the `<` skips it.
      const call = source.indexOf('defineProvider<')
      if (call === -1)
        continue
      const match = /\bid:\s*'([\w-]+)'/.exec(source.slice(call, call + 400))
      if (match)
        ids.set(match[1], file)
    }
  }

  // `artistryDrivers` skips a module that exports no declaration, so a shared helper beside
  // the drivers is not a vendor. The same test applies here: `export default declaration`
  // is how every driver module ends, and `job` is the member the registry requires.
  for (const root of ARTISTRY_ROOTS) {
    let files
    try {
      files = await walk(root)
    }
    catch {
      continue // a plugin package that ships no artistry drivers
    }
    for (const file of files) {
      if (EXEMPT.some(pattern => pattern.test(file)))
        continue
      const source = await readFile(join(ROOT, file), 'utf8')
      if (!/export default\b/.test(source) || !/\bjob:\s*\{/.test(source))
        continue
      ids.set(basename(file, extname(file)), file)
    }
  }

  return ids
}

/** Import specifiers in a file, with the line each appears on. */
function specifiers(source) {
  const found = []
  const pattern = /(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g
  for (const match of source.matchAll(pattern)) {
    const line = source.slice(0, match.index).split('\n').length
    found.push({ specifier: match[1], line })
  }
  return found
}

/**
 * Whether a hit is a comment rather than code. Approximate: prose naming an id does not
 * fail the gate.
 */
function isComment(line) {
  const trimmed = line.trim()
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('<!--')
}

function providerLiteralPattern(id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Quoted, so `'web-llm'` is a hit and `web-llm-recommended` or prose is not.
  return new RegExp(`(['"\`])${escaped}\\1`, 'g')
}

const violations = []

async function auditImports(file) {
  const source = await readFile(join(ROOT, file), 'utf8')

  for (const { specifier, line } of specifiers(source)) {
    if (!OFFENDING_SPECIFIER.test(specifier) || ALLOWED_SPECIFIER.test(specifier))
      continue
    violations.push({
      file,
      line,
      rule: 'import',
      detail: specifier,
    })
  }
}

async function auditLiterals(file, ids) {
  const source = await readFile(join(ROOT, file), 'utf8')
  const lines = source.split('\n')

  for (const [id] of ids) {
    for (const match of source.matchAll(providerLiteralPattern(id))) {
      const line = source.slice(0, match.index).split('\n').length
      if (isComment(lines[line - 1] ?? ''))
        continue
      violations.push({
        file,
        line,
        rule: 'provider-id',
        detail: id,
      })
    }
  }
}

const ids = await providerIds()
const files = []
for (const root of APP_ROOTS)
  files.push(...await walk(root))

for (const file of files) {
  if (isExempt(file))
    continue
  await auditImports(file)
  await auditLiterals(file, ids)
}

if (violations.length === 0) {
  console.log(`provider-agnostic: ok (${ids.size} provider ids, ${files.length} app files)`)
  process.exit(0)
}

const byFile = new Map()
for (const violation of violations) {
  byFile.set(violation.file, [
    ...(byFile.get(violation.file) ?? []),
    violation,
  ])
}

const listing = process.argv.includes('--list')
const sorted = [
  ...byFile.entries(),
].sort((a, b) => b[1].length - a[1].length)
console.error(`provider-agnostic: ${violations.length} violation(s) in ${byFile.size} file(s)\n`)
for (const [file, hits] of sorted) {
  console.error(`  ${file}  (${hits.length})`)
  if (!listing)
    continue
  for (const hit of hits)
    console.error(`    ${hit.line}: ${hit.rule} ${hit.detail}`)
}
console.error('\nApp code may not name a provider or import an inference package other than')
console.error('`@proj-airi/inference-sdk`. Providers arrive as plugins; declare the fact on')
console.error('the provider definition and read it from the catalogue (`stores/providers/catalog`).')
process.exit(1)
