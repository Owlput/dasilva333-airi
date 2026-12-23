/**
 * Laya's model cache, registered with the SDK cache registry.
 * - `createLayaStore()` extends the generic Cache Storage store over `laya-cache` with a per-file presence check and a download.
 * - `./model` fills the same cache (`LAYA_CACHE_NAME`); this module is the read/measure/pre-fetch side.
 */

import type { ModelDownloadOptions, ModelStore } from '@proj-airi/inference-sdk/cache-contract'

import { getModelStore, registerModelStore } from '@proj-airi/inference-sdk/cache-registry'
import { createCacheStorageStore } from '@proj-airi/inference-sdk/cache-stores'

export const LAYA_HF_REPO = 'tozp/laya-onnx'
export const LAYA_FP16_HF_REPO = 'tozp/laya-onnx-fp16'
export const LAYA_INT8_MODEL_FILE = 'model_int8.onnx'
export const LAYA_FP16_MODEL_FILE = 'model_fp16.onnx'

/** The Cache Storage scope the worker fills and the settings pages report. */
export const LAYA_CACHE_NAME = 'laya-cache'

/** The two model ids a settings row may ask about, and the file each arrives as. */
export const LAYA_MODEL_IDS = [LAYA_HF_REPO, LAYA_FP16_HF_REPO] as const

export const LAYA_BUNDLE_FILES = [
  LAYA_INT8_MODEL_FILE,
  'tokenizer.json',
  'tokenizer_config.json',
  'rl_agent_config.json',
] as const

/** Bytes below this mean a truncated download, not a small model. */
const LAYA_MODEL_MIN_BYTES = 50_000_000

/** Which file an id denotes. Unknown ids get the INT8 build, which the repo defaults to. */
function modelFile(modelId: string): string {
  return modelId.includes('fp16')
    ? LAYA_FP16_MODEL_FILE
    : LAYA_INT8_MODEL_FILE
}

/** Which repo an id denotes. */
function modelRepo(modelId: string): string {
  return modelId.includes('fp16')
    ? LAYA_FP16_HF_REPO
    : LAYA_HF_REPO
}

function modelUrl(modelId: string, fileName: string): string {
  return `https://huggingface.co/${modelRepo(modelId)}/resolve/main/${fileName}`
}

/** The bundle a model id needs: its weights, then the tokenizer and agent config. */
function bundleFor(modelId: string): string[] {
  return [
    modelFile(modelId),
    'tokenizer.json',
    'tokenizer_config.json',
    'rl_agent_config.json',
  ]
}

/**
 * Size of a stored response: `content-length` when present, else the body length.
 * Reading a multi-hundred-megabyte body just to count it is avoidable.
 */
async function responseSize(response: Response | undefined): Promise<number> {
  if (!response)
    return 0
  const contentLength = Number(response.headers.get('content-length')) || 0
  if (contentLength > 0)
    return contentLength
  return (await response.clone().blob()).size
}

/** Fetch one file into the store, reporting progress and verifying the length. */
async function fetchFile(store: ModelStore, modelId: string, fileName: string, options?: ModelDownloadOptions): Promise<void> {
  const fileUrl = modelUrl(modelId, fileName)
  const cached = await store.match?.(fileUrl)

  if (cached) {
    if (fileName.endsWith('.onnx')) {
      const size = await responseSize(cached)
      if (size < LAYA_MODEL_MIN_BYTES) {
        // NOTICE: an interrupted download leaves a short entry behind, and Cache
        // Storage will keep serving it. Evict so the fetch below starts clean.
        await store.clear(fileUrl)
      }
      else {
        options?.onProgress?.({
          file: fileName,
          loaded: size,
          total: size,
          percentage: 100,
        })
        return
      }
    }
    else {
      options?.onProgress?.({
        file: fileName,
        loaded: 1,
        total: 1,
        percentage: 100,
      })
      return
    }
  }

  const response = await fetch(fileUrl, { redirect: 'follow' })
  if (!response.ok || !response.body)
    throw new Error(`Failed to download ${fileName}: HTTP ${response.status} ${response.statusText}`)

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

    options?.onProgress?.({
      file: fileName,
      loaded: receivedBytes,
      total: contentLength,
      percentage,
    })
  }

  if (contentLength > 0 && receivedBytes < contentLength)
    throw new Error(`Download of ${fileName} was interrupted: received ${receivedBytes} of ${contentLength} bytes.`)

  const fullBlob = new Blob(chunks as BlobPart[], { type: 'application/octet-stream' })
  await store.put?.(fileUrl, new Response(fullBlob, {
    headers: {
      'content-length': String(receivedBytes),
      'content-type': 'application/octet-stream',
    },
  }))
}

/**
 * The generic Cache Storage store over `laya-cache`, with a per-model presence check and
 * a download. `has` is replaced: the scope is whole-cache, so the generic answer
 * ("anything cached") is not the settings row's question (are the INT8 weights here).
 */
export function createLayaStore(): ModelStore {
  const generic = createCacheStorageStore({
    id: 'laya',
    cacheName: LAYA_CACHE_NAME,
    owns: modelId => modelId.includes('laya'),
    wholeCache: true,
  })

  return {
    ...generic,
    async has(modelId) {
      if (!LAYA_MODEL_IDS.includes(modelId as typeof LAYA_MODEL_IDS[number]))
        return generic.has(modelId)
      const response = await generic.match?.(modelUrl(modelId, modelFile(modelId)))
      return await responseSize(response) > LAYA_MODEL_MIN_BYTES
    },
    async download(modelId, options) {
      for (const fileName of bundleFor(modelId))
        await fetchFile(generic, modelId, fileName, options)
    },
  }
}

/** Register the Laya store. Called by the local provider plugin with the other engines. */
export function registerLayaStore(): void {
  registerModelStore(createLayaStore())
}

/** The registered Laya store, or `null` on a host that never registered one. */
export function layaStore(): ModelStore | null {
  return getModelStore('laya')
}

/** Whether `modelId`'s weights are cached and complete. */
export async function isLayaDownloaded(modelId: string = LAYA_HF_REPO): Promise<boolean> {
  return await layaStore()?.has(modelId) ?? false
}

/** Bytes the Laya cache holds, for the settings row's size. */
export async function getLayaCacheSize(): Promise<number> {
  return await layaStore()?.measure() ?? 0
}

export async function clearLayaCache(): Promise<void> {
  await layaStore()?.clear()
}

/** A model id's bundle, fetched through the store. Rejects when no store is registered. */
export async function downloadLayaModel(modelId: string = LAYA_HF_REPO, options?: ModelDownloadOptions): Promise<void> {
  const store = layaStore()
  if (!store?.download)
    throw new TypeError('This host did not register a Laya model store.')
  await store.download(modelId, options)
}
