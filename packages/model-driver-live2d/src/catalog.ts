/**
 * The Live2D driver's downloadable-model catalog.
 *
 * AIRI used to fetch these two Hiyori archives at **build time** — a `Download(...)` entry in every app's vite
 * config staged them into `packages/stage-ui/src/assets`, and the host store served them as bundled preset
 * URLs. The fetch moved to the user's request: the model picker lists these rows, streams the bytes through
 * `downloadModel`, and hands the resulting `File` to the SAME `requestImport` path a locally picked file takes
 * (D-11). Nothing about committing changes: identity is still `Adapter.mintModelId` and the bytes are still
 * written by the import flow into `model.{modelId}.bytes` — a download only *obtains input*, which is what a
 * picker was always allowed to do, like its own file input.
 *
 * The URLs live here, in the driver, because the driver knows what a loadable Live2D archive is.
 * `packages/stage-ui/src/stores/display-models.ts` imports these constants instead of restating them, so the
 * legacy presets and the picker rows cannot drift apart.
 *
 * // NOTICE: `dist.ayaka.moe` answers `Access-Control-Allow-Origin: *` on GET (Cloudflare-fronted), and the
 * renderer windows allow `connect-src https:` (apps/stage-tamagotchi/src/renderer/index.html), so the fetch
 * works from a page and from Electron alike. The sizes are measured `Content-Length`s and only drive the row
 * label and the progress fallback — never an integrity check. (The Cubism core script stays a build-time
 * download: it is a runtime JS dependency of the renderer, not a model.)
 */

/** One model the picker offers to download: enough to fetch it and hand it over, nothing else. */
export interface DownloadableModel {
  /** Stable key for per-row download state; not an AIRI model id and never persisted as one. */
  id: string
  /** The catalog row's display name. The imported record's own name comes from the archive, not from here. */
  name: string
  url: string
  /** The name handed to the import flow; the probe keys its format reading on it. */
  fileName: string
  contentType: string
  /** Measured size, used for the row label and as the progress denominator when the response names none. */
  byteSize: number
}

export const LIVE2D_MODEL_HIYORI_FREE: DownloadableModel = {
  id: 'hiyori-free',
  name: 'Hiyori (Free)',
  url: 'https://dist.ayaka.moe/live2d-models/hiyori_free_zh.zip',
  fileName: 'hiyori_free_zh.zip',
  contentType: 'application/zip',
  byteSize: 2_942_769,
}

export const LIVE2D_MODEL_HIYORI_PRO: DownloadableModel = {
  id: 'hiyori-pro',
  name: 'Hiyori (Pro)',
  url: 'https://dist.ayaka.moe/live2d-models/hiyori_pro_zh.zip',
  fileName: 'hiyori_pro_zh.zip',
  contentType: 'application/zip',
  byteSize: 4_482_221,
}

export const LIVE2D_DOWNLOADABLE_MODELS: readonly DownloadableModel[] = [
  LIVE2D_MODEL_HIYORI_FREE,
  LIVE2D_MODEL_HIYORI_PRO,
]

export interface ModelDownloadProgress {
  received: number
  /** The declared length, or the catalog's estimate when the response names none. */
  total: number
}

export interface ModelDownloadOptions {
  onProgress?: (progress: ModelDownloadProgress) => void
  signal?: AbortSignal
}

/**
 * Fetch one catalog model into memory as a `File` — the shape `requestImport` takes.
 *
 * The whole body is held because the import flow speaks in files, not streams; a Hiyori archive is a few
 * megabytes, and the picker refuses to run a second download while one is open. Progress is best-effort: a
 * response without `Content-Length` still counts bytes against the catalog's estimate.
 */
export async function downloadModel(model: DownloadableModel, options: ModelDownloadOptions = {}): Promise<File> {
  const response = await fetch(model.url, { signal: options.signal })
  if (!response.ok)
    throw new Error(`Download failed: HTTP ${response.status}`)
  if (!response.body)
    throw new Error('Download failed: the response carried no body')

  const declared = Number(response.headers.get('content-length'))
  const total = Number.isFinite(declared) && declared > 0
    ? declared
    : model.byteSize
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0

  for (;;) {
    const { done, value } = await reader.read()
    if (done)
      break
    if (!value)
      continue
    chunks.push(value)
    received += value.byteLength
    options.onProgress?.({ received, total })
  }

  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new File([bytes], model.fileName, { type: model.contentType })
}
