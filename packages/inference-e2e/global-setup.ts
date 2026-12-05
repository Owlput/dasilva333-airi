/**
 * Downloads the model files once, outside the browser.
 *
 * This is the disk half of the cache, and it is best-effort on purpose: a Node
 * fetch cannot follow whatever route the browser takes out of a sandboxed or
 * firewalled network, and in that environment it fails with a connect timeout
 * while Chromium downloads the same file without complaint. Failing the run here
 * would make the cache mandatory; instead the browser warm-up falls back to
 * Hugging Face for whatever is missing (`src/warm-model-cache.ts`), which costs
 * one download instead of breaking.
 *
 * `model-cache/` is gitignored: it is a cache, not a fixture.
 */

import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { huggingFaceUrl, MODEL_FILES } from './src/model-files'

const outputDir = join(import.meta.dirname, 'model-cache')

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  }
  catch {
    return false
  }
}

export default async function setup(): Promise<void> {
  // `publicDir` must exist even when every download fails, or the dev server
  // answers a missing model file with the SPA fallback page instead of a 404.
  await mkdir(outputDir, { recursive: true })

  for (const file of MODEL_FILES) {
    const target = join(outputDir, file)
    if (await exists(target))
      continue

    const url = huggingFaceUrl(file)
    const startedAt = Date.now()
    try {
      const response = await fetch(url)
      if (!response.ok)
        throw new Error(`HTTP ${response.status}`)

      const bytes = new Uint8Array(await response.arrayBuffer())
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, bytes)
      console.info(`[inference-e2e] cached ${file} (${Math.round(bytes.byteLength / 1024)} kB, ${Date.now() - startedAt} ms)`)
    }
    catch (error) {
      const reason = (error as { cause?: { code?: string } })?.cause?.code ?? (error as Error).message
      console.warn(`[inference-e2e] node could not download ${file} (${reason}); the browser will fetch it instead`)
    }
  }
}
