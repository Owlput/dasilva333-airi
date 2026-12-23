#!/usr/bin/env node
/**
 * Run one package's Vitest suite without letting Vite spawn a child process.
 *
 * `pnpm -F <pkg> test` and `vitest run` both die with `spawn EPERM` on a machine
 * whose sandbox forbids child processes with piped stdio (an agent sandbox, a locked
 * down CI runner). Two unrelated Vite behaviours cause it, and this script replaces
 * both with in-process equivalents:
 *
 * 1. **esbuild's service.** Vite bundles the config file with esbuild and transforms
 *    TypeScript with it; esbuild talks to a spawned binary over pipes. This script
 *    loads the package's own config through `ts.transpileModule` and supplies an
 *    inline config (`configFile: false`, `esbuild: false`) whose plugin transpiles
 *    TypeScript the same way.
 * 2. **`exec('net use')`.** On Windows, Vite probes mapped network drives by running
 *    `net use` before it trusts a real path. The probe is patched to answer "no
 *    mapped drives", which only affects how Vite rewrites UNC real paths.
 *
 * The suite itself is untouched: same config, same aliases, same test options, same
 * worker pool — only the transforms run elsewhere.
 *
 * Usage:
 *   node scripts/vitest-local.mjs packages/inference-sdk
 *   node scripts/vitest-local.mjs packages/inference-sdk src/chat.test.ts
 *   node scripts/vitest-local.mjs plugins/inference-kokoro --run src/kokoro
 *
 * Every argument after the package is passed to Vitest as a name filter.
 *
 * NOTICE: Vue single-file components are not supported. `@vitejs/plugin-vue` compiles
 * a `<script lang="ts">` block with esbuild, so a suite that imports a `.vue` file
 * still needs the real runner; the failure names the file it could not transform.
 */

import process from 'node:process'

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'

// NOTICE: patch through CJS before anything imports Vite. A builtin's ESM facade is
// snapshotted on first ESM import, so a patch applied afterwards would not be seen.
const require = createRequire(import.meta.url)

const childProcess = require('node:child_process')

const realExec = childProcess.exec

childProcess.exec = function patchedExec(...args) {
  const [command, options, callback] = args
  if (typeof command === 'string' && command.trim() === 'net use') {
    const done = typeof options === 'function'
      ? options
      : callback
    queueMicrotask(() => done?.(null, '', ''))
    return {
      kill() {},
      on() {},
      unref() {},
    }
  }
  return realExec.apply(this, args)
}

const { default: ts } = await import('typescript')
const { startVitest } = await import('vitest/node')

/** Config file names Vitest looks for, in its own order. */
const CONFIG_NAMES = [
  'vitest.config.ts',
  'vitest.config.mts',
  'vitest.config.js',
  'vitest.config.mjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.js',
  'vite.config.mjs',
]

const [target, ...filters] = process.argv.slice(2)
if (!target) {
  console.error('usage: node scripts/vitest-local.mjs <package-dir> [...filters]')
  process.exit(2)
}

const root = resolve(target)
if (!existsSync(root)) {
  console.error(`[vitest-local] no such directory: ${root}`)
  process.exit(2)
}

/** Transpile TypeScript with `ts.transpileModule`: pure JS, no child process. */
function typescriptInProcess() {
  return {
    name: 'vitest-local-typescript',
    enforce: 'pre',
    transform(code, id) {
      const [file] = id.split('?')
      if (!file.endsWith('.ts') && !file.endsWith('.tsx'))
        return null

      const result = ts.transpileModule(code, {
        compilerOptions: {
          jsx: ts.JsxEmit.Preserve,
          module: ts.ModuleKind.ESNext,
          sourceMap: true,
          target: ts.ScriptTarget.ES2022,
          verbatimModuleSyntax: false,
        },
        fileName: file,
      })

      return { code: result.outputText, map: result.sourceMapText ?? null }
    },
  }
}

/**
 * Load a package's own Vitest config without Vite.
 *
 * A `.ts` config is transpiled beside itself and imported, so `import.meta.dirname`
 * and relative imports keep meaning what they mean for the package; the copy is
 * removed again. A plain ESM config is imported where it is.
 */
async function loadConfig(packageDir) {
  const name = CONFIG_NAMES.find(candidate => existsSync(join(packageDir, candidate)))
  if (!name)
    return {}

  const path = join(packageDir, name)
  if (!path.endsWith('.ts') && !path.endsWith('.mts')) {
    const module = await import(`file://${path}`)
    return await resolved(module.default)
  }

  const source = readFileSync(path, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      sourceMap: false,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: false,
    },
    fileName: path,
  })

  const copy = join(packageDir, `${basename(name, name.endsWith('.mts')
    ? '.mts'
    : '.ts')}.vitest-local.mjs`)
  writeFileSync(copy, outputText, 'utf8')
  try {
    const module = await import(`file://${copy}`)
    return await resolved(module.default)
  }
  finally {
    rmSync(copy, { force: true })
  }
}

/**
 * A config may be an object, a promise of one, or a function of the environment —
 * `defineConfig(({ mode }) => ({ ... }))`, which `stage-ui` uses. Answer the object.
 */
async function resolved(config) {
  const value = await config
  if (typeof value !== 'function')
    return value ?? {}
  return await value({ command: 'serve', isSsrBuild: false, mode: 'test' })
}

const loaded = await loadConfig(root)

if (typeof loaded === 'function' || typeof loaded?.then === 'function') {
  console.error('[vitest-local] the package config did not resolve to an object.')
  process.exit(2)
}

const { test: loadedTest, plugins: loadedPlugins, ...loadedVite } = loaded

const vitest = await startVitest('test', filters, {
  ...loadedTest,
  pool: 'threads',
  root,
  watch: false,
}, {
  ...loadedVite,
  configFile: false,
  esbuild: false,
  plugins: [
    typescriptInProcess(),
    ...(loadedPlugins ?? []),
  ],
})

await vitest?.close()

const failed = vitest?.state.getCountOfFailedTests() ?? 1
if (failed > 0)
  console.error(`[vitest-local] ${failed} test(s) failed in ${root}`)
process.exit(failed > 0
  ? 1
  : 0)
