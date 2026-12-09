/* eslint-disable antfu/no-top-level-await -- A setup file is awaited by the test
   runner *before* the test module is imported, which is the only way to establish
   per-file, origin-wide facts (the GPU probe, the cache router) early enough for a
   test module to branch on them while it is being collected. There is no
   application build that could be broken by it here. */

/**
 * Per-file browser setup, run before any test module is imported.
 *
 * Three things happen here, all of them because a provider's behaviour depends on
 * the state of the *origin*, not on the page:
 *
 * 1. **Origin storage is cleared.** Cache Storage and OPFS are per-origin and
 *    survive between test files, and Chromium gives an ephemeral profile a quota
 *    of a couple of gigabytes. A suite that runs Laya (414 MB) after Moondream
 *    (1.5 GB) would otherwise fail the later provider with "Quota exceeded" — an
 *    provider failure caused entirely by the test runner. The disk cache is what
 *    makes this cheap: the weights are local, so re-populating the browser's
 *    caches costs a localhost read, not a download.
 * 2. **The model cache router is installed** before any test module is imported,
 *    because a provider's module scope is where a worker URL is bound and a test
 *    module is where the first `fetch` can start; registering later races it.
 * 3. **The GPU facts are published**, so a suite can decide at collection time
 *    whether it applies, and a skipped one says why.
 */

import { commands } from 'vitest/browser'

import { probeGpu, publishGpuFacts } from './gpu'

async function clearOriginStorage(): Promise<void> {
  for (const name of await caches.keys())
    await caches.delete(name)

  const root = await navigator.storage.getDirectory()
  const entries = (root as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries()
  for await (const [name] of entries)
    await root.removeEntry(name, { recursive: true })
}

await clearOriginStorage()

const report = await commands.installModelCache()
console.info(`[inference-e2e] model cache router installed, serving from ${report.servedFrom}`)

const gpu = await probeGpu()
publishGpuFacts(gpu)
console.info(`[inference-e2e] webgpu adapter: ${gpu.available ? `${gpu.vendor}/${gpu.architecture} f16=${gpu.shaderF16}` : 'none'}`)
