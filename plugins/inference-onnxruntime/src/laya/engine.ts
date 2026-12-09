/**
 * Laya (System-1) cache utilities.
 *
 * The provider itself lives in `./client` (`getLayaProvider()`, an
 * `InferenceProvider<'label'>`: `activate` + `invoke`). What stays here is what
 * belongs to the app rather than
 * to the provider: the CacheStorage download, the cache probes and the file names
 * a settings page shows. The historical session shims (`loadLayaSession`,
 * `runLayaSystemOne`, `resetLayaSession`, `terminateLayaWorker`, the no-op ORT
 * configurator) are gone — every caller uses the provider now, and none of them
 * needs a second path to the same worker.
 *
 * The bytes go through the host's `laya` model store rather than through
 * `caches` directly: which storage holds them is the host's business, and the
 * same functions then answer honestly on a host with no Cache Storage at all.
 */

import { getModelStore } from '@proj-airi/inference-sdk/cache-registry'

export const LAYA_HF_REPO = 'tozp/laya-onnx'
export const LAYA_INT8_MODEL_FILE = 'model_int8.onnx'
export const LAYA_FP16_MODEL_FILE = 'model_fp16.onnx'

/**
 * The Cache Storage scope the worker fills and this page reports.
 *
 * The worker (`./model`) opens it by this name, which is why the constant lives
 * here rather than in a host: one writer, one reader, one string.
 */
export const LAYA_CACHE_NAME = 'laya-cache'

export const LAYA_BUNDLE_FILES = [
  LAYA_INT8_MODEL_FILE,
  'tokenizer.json',
  'tokenizer_config.json',
  'rl_agent_config.json',
] as const

/** Bytes below this mean a truncated download, not a small model. */
const LAYA_MODEL_MIN_BYTES = 50_000_000

export interface LayaDownloadProgress {
  file: string
  loaded: number
  total: number
  percentage: number
}

function store() {
  return getModelStore('laya')
}

function modelUrl(fileName: string): string {
  return `https://huggingface.co/${LAYA_HF_REPO}/resolve/main/${fileName}`
}

/** Size of a cached response, from `content-length` or by measuring its body. */
async function responseSize(response: Response | undefined): Promise<number> {
  if (!response)
    return 0
  const contentLength = Number(response.headers.get('content-length')) || 0
  if (contentLength > 0)
    return contentLength
  return (await response.clone().blob()).size
}

export async function isLayaDownloaded(precision: 'int8' | 'fp16' = 'int8'): Promise<boolean> {
  const target = store()
  if (!target?.match)
    return false

  try {
    const file = precision === 'fp16' ? LAYA_FP16_MODEL_FILE : LAYA_INT8_MODEL_FILE
    return await responseSize(await target.match(modelUrl(file))) > LAYA_MODEL_MIN_BYTES
  }
  catch {
    return false
  }
}

/** Whether this host's Laya cache holds any entry at all. */
export async function isLayaModelCached(): Promise<boolean> {
  try {
    return await store()?.has('laya') ?? false
  }
  catch {
    return false
  }
}

/** Bytes the Laya cache holds, for the settings row's size. */
export async function getLayaCacheSize(): Promise<number> {
  try {
    return await store()?.measure() ?? 0
  }
  catch {
    return 0
  }
}

export async function clearLayaCache(): Promise<void> {
  await store()?.clear()
}

export async function downloadLayaModel(options?: {
  precision?: 'int8' | 'fp16'
  onProgress?: (progress: LayaDownloadProgress) => void
}): Promise<void> {
  const target = store()
  if (!target?.put) {
    throw new TypeError('This host has no Laya model store registered.')
  }

  const precision = options?.precision ?? 'int8'
  const modelFile = precision === 'fp16' ? LAYA_FP16_MODEL_FILE : LAYA_INT8_MODEL_FILE
  const filesToDownload = [
    modelFile,
    'tokenizer.json',
    'tokenizer_config.json',
    'rl_agent_config.json',
  ]

  for (const fileName of filesToDownload) {
    const fileUrl = modelUrl(fileName)
    const cached = await target.match?.(fileUrl)

    if (cached) {
      if (fileName.endsWith('.onnx')) {
        const size = await responseSize(cached)
        if (size < LAYA_MODEL_MIN_BYTES) {
          console.warn(`[LayaProvider] Existing cache entry for ${fileName} is truncated (${size} bytes). Evicting...`)
          await target.clear(fileUrl)
        }
        else {
          options?.onProgress?.({ file: fileName, loaded: size, total: size, percentage: 100 })
          continue
        }
      }
      else {
        options?.onProgress?.({ file: fileName, loaded: 1, total: 1, percentage: 100 })
        continue
      }
    }

    const response = await fetch(fileUrl, { redirect: 'follow' })
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download ${fileName}: HTTP ${response.status} ${response.statusText}`)
    }

    const contentLength = Number(response.headers.get('content-length')) || 0
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let receivedBytes = 0

    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      chunks.push(value)
      receivedBytes += value.length
      const percentage = contentLength > 0
        ? Math.min(100, Math.round((receivedBytes / contentLength) * 100))
        : 0

      options?.onProgress?.({ file: fileName, loaded: receivedBytes, total: contentLength, percentage })
    }

    if (contentLength > 0 && receivedBytes < contentLength) {
      throw new Error(`Download of ${fileName} was interrupted: received ${receivedBytes} of ${contentLength} bytes.`)
    }

    const fullBlob = new Blob(chunks as BlobPart[], { type: 'application/octet-stream' })
    await target.put(fileUrl, new Response(fullBlob, {
      headers: {
        'content-length': String(receivedBytes),
        'content-type': 'application/octet-stream',
      },
    }))
  }
}

export async function deleteLayaModel(): Promise<void> {
  await clearLayaCache()
}
