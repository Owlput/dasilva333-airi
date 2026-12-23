#!/usr/bin/env node
/**
 * Runs this package's suites without Vite or esbuild; `pnpm test` is authoritative and CI runs it.
 * With no arguments it discovers every `*.test.ts` under `src/`; a new entry point needs a line in `FIXED`.
 * A suite needing `vi.fn`, snapshots or module mocks cannot run here. Node ≥ 22.15.
 *
 *   node --experimental-transform-types --no-warnings scripts/run-suites.mjs [suite files…]
 */
import process from 'node:process'

import { existsSync, readdirSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { runAll } from './suite-assertions'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = resolve(HERE, '..')
const SOURCE = resolve(PACKAGE_ROOT, 'src')

const FIXED = new Map([
  // A suite imports `vitest`; that specifier resolves to this subset, so the suite files need no edit.
  [
    'vitest',
    resolve(HERE, 'suite-assertions.mjs'),
  ],
  [
    '@proj-airi/stage-renderer-sdk',
    resolve(SOURCE, 'index.ts'),
  ],
  [
    '@proj-airi/stage-renderer-sdk/host',
    resolve(SOURCE, 'host/index.ts'),
  ],
  [
    '@proj-airi/stage-renderer-sdk/testing',
    resolve(SOURCE, 'host/testing/index.ts'),
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    const fixed = FIXED.get(specifier)
    if (fixed)
      return { url: pathToFileURL(fixed).href, shortCircuit: true }

    // The package's imports are extensionless, which Node does not resolve for TypeScript. `base` may be
    // a directory, so only a real file is returned — otherwise Node reads it and fails with EISDIR.
    if (specifier.startsWith('.') && context.parentURL) {
      const base = fileURLToPath(new URL(specifier, context.parentURL))
      for (const candidate of [
        `${base}.ts`,
        resolve(base, 'index.ts'),
        base,
      ]) {
        if (!existsSync(candidate) || !statSync(candidate).isFile())
          continue
        return { url: pathToFileURL(candidate).href, shortCircuit: true }
      }
    }

    return nextResolve(specifier, context)
  },
})

function discover(directory) {
  const found = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules')
      continue
    const full = resolve(directory, entry.name)
    if (entry.isDirectory())
      found.push(...discover(full))
    else if (entry.name.endsWith('.test.ts'))
      found.push(full)
  }
  return found
}

const arguments_ = process.argv.slice(2)
const suites = arguments_.length > 0
  ? arguments_.map(file => resolve(file))
  : discover(SOURCE).sort()

if (suites.length === 0) {
  console.error(`No *.test.ts found under ${SOURCE}`)
  process.exitCode = 1
}
else {
  for (const suite of suites)
    await import(pathToFileURL(suite).href)

  const report = await runAll()

  for (const failure of report.failed) {
    console.error(`\nFAILED ${failure.title}`)
    console.error(failure.error?.stack ?? String(failure.error))
  }

  console.info(`\n${suites.length} suites: ${report.passed} passed, ${report.failed.length} failed`)
  process.exitCode = report.failed.length > 0
    ? 1
    : 0
}
