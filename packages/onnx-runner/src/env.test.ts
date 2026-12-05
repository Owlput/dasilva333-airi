/**
 * What `configureOrt()` writes into the runtime environment.
 *
 * The `configured` flag and the ORT environment are both module state, and the
 * flag makes the first call final for the lifetime of the realm — so every case
 * re-imports the package after `vi.resetModules()` and starts from the untouched
 * defaults instead of from the previous case's configuration.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

async function loadRunner(): Promise<typeof import('./index')> {
  return await import('./index')
}

beforeEach(() => {
  vi.resetModules()
})

describe('configureOrt', () => {
  it('points the runtime at the bundled artifacts as an object of two URLs', async () => {
    const { configureOrt, env, ORT_ARTIFACTS } = await loadRunner()

    configureOrt({ crossOriginIsolated: false, hardwareConcurrency: 4 })

    // The *object* form is the whole point: a string is treated as a prefix that
    // disables the embedded loader factory and makes ORT fetch both files from
    // that base, which is what sent transformers to a CDN before this existed.
    expect(typeof env.wasm.wasmPaths).toBe('object')
    expect(env.wasm.wasmPaths).toEqual(ORT_ARTIFACTS)
    expect(Object.keys(env.wasm.wasmPaths as object).sort()).toEqual(['mjs', 'wasm'])
  })

  it('exposes both artifacts as non-empty URLs the bundler emitted', async () => {
    const { ORT_ARTIFACTS } = await loadRunner()

    // Their exact shape belongs to Vite (a dev-server URL here, a hashed asset in
    // a build), so only the properties that matter to ORT are pinned.
    for (const artifact of [ORT_ARTIFACTS.wasm, ORT_ARTIFACTS.mjs]) {
      expect(typeof artifact).toBe('string')
      expect(artifact.length).toBeGreaterThan(0)
    }
    expect(ORT_ARTIFACTS.wasm).toContain('.wasm')
    expect(ORT_ARTIFACTS.mjs).toContain('.mjs')
  })

  it('runs single-threaded when the page is not cross-origin isolated', async () => {
    const { configureOrt, env } = await loadRunner()

    // Without COOP/COEP the threaded build cannot start, and ORT fails at session
    // creation rather than falling back — so this has to be decided up front.
    configureOrt({ crossOriginIsolated: false, hardwareConcurrency: 8 })

    expect(env.wasm.numThreads).toBe(1)
  })

  it('uses the isolated page\'s cores, capped by the runtime', async () => {
    const { configureOrt, env } = await loadRunner()

    configureOrt({ crossOriginIsolated: true, hardwareConcurrency: 16 })

    // The cap is `MAX_WASM_THREADS`; the exact number is `resolveThreadCount`'s
    // contract (threads.test.ts), so this only pins that the isolation answer
    // actually reaches the environment.
    expect(env.wasm.numThreads).toBeGreaterThan(1)
    expect(env.wasm.numThreads).toBeLessThanOrEqual(16)
  })

  it('keeps SIMD on and the asyncify proxy off', async () => {
    const { configureOrt, env } = await loadRunner()

    configureOrt({ crossOriginIsolated: true, hardwareConcurrency: 8 })

    expect(env.wasm.simd).toBe(true)
    // The proxy moves inference into a second worker through the asyncify build,
    // a third artifact this repo does not ship.
    expect(env.wasm.proxy).toBe(false)
  })

  it('lets the first call win, because the configuration cannot be re-applied', async () => {
    const { configureOrt, env } = await loadRunner()

    configureOrt({ crossOriginIsolated: true, hardwareConcurrency: 16 })
    const threadsFromFirstLoad = env.wasm.numThreads
    configureOrt({ crossOriginIsolated: false, hardwareConcurrency: 2 })

    // Workers have several importers (their own graph, a shared helper, a lazy
    // import), and the previous behaviour was that whichever one ran last decided
    // the thread count. The second call must change nothing.
    expect(env.wasm.numThreads).toBe(threadsFromFirstLoad)
    expect(env.wasm.numThreads).toBeGreaterThan(1)
  })
})
