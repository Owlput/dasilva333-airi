/**
 * The browser half of the model cache.
 *
 * `@huggingface/transformers` keeps downloaded model files in Cache Storage under
 * `transformers-cache`, keyed by the URL it would have requested. Seeding that
 * cache means the engine finds every file on the first `caches.match` and never
 * runs its own download — which matters because the library paces that download
 * at roughly 120 KB/s, while a plain `fetch` of the same bytes runs at a few MB/s.
 *
 * The bytes come from the local copy `global-setup.ts` leaves in `model-cache/`,
 * served by the dev server. When that copy is absent (a fresh checkout on a
 * network Node cannot reach), the file is fetched from Hugging Face instead, so
 * the suite still runs — it just pays for the download.
 *
 * The cache key has to be the exact URL the library asks for, which is why
 * `model-files.ts` mirrors `env.remoteHost` and `env.remotePathTemplate` instead of
 * guessing: a mismatch is not an error, it is a silent fall back to the slow path.
 */

import { env } from '@huggingface/transformers'

import { huggingFaceUrl, localModelUrl, MODEL_FILES } from './model-files'

export interface WarmCacheReport {
  /** Files already in Cache Storage, so nothing was fetched. */
  reused: string[]
  /** Files seeded, with where the bytes came from. */
  seeded: Array<{ file: string, source: 'local' | 'huggingface' }>
}

export async function warmTransformersCache(): Promise<WarmCacheReport> {
  // `env.useBrowserCache` is what makes the library consult Cache Storage at all.
  if (!env.useBrowserCache)
    throw new Error('transformers browser cache is disabled; the model would be re-downloaded every run')

  const cache = await caches.open('transformers-cache')
  const report: WarmCacheReport = { reused: [], seeded: [] }

  for (const file of MODEL_FILES) {
    const key = huggingFaceUrl(file)
    if (await cache.match(key)) {
      report.reused.push(file)
      console.warn(`[e2e] cache hit: ${file}`)
      continue
    }

    const startedAt = Date.now()
    let source: 'local' | 'huggingface' = 'local'
    let response = await fetch(localModelUrl(file))

    // A dev server answers a missing public file with the SPA fallback page, so
    // `ok` alone would happily cache HTML as a model weight.
    if (!isModelFileResponse(response)) {
      source = 'huggingface'
      response = await fetch(key)
    }
    if (!isModelFileResponse(response))
      throw new Error(`[inference-e2e] could not obtain ${file}: HTTP ${response.status} from the local cache and from huggingface.co`)

    await cache.put(key, response.clone())
    const bytes = Number(response.headers.get('content-length') ?? 0)
    report.seeded.push({ file, source })
    console.warn(`[e2e] seeded ${file} from ${source} (${Math.round(bytes / 1024)} kB, ${Date.now() - startedAt} ms)`)
  }

  return report
}

function isModelFileResponse(response: Response): boolean {
  if (!response.ok)
    return false
  const contentType = response.headers.get('content-type') ?? ''
  return !contentType.includes('text/html')
}
