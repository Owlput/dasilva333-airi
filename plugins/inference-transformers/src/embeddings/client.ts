/**
 * Main-thread client for the local embedding provider.
 *
 * Unlike the provider adapters in `@proj-airi/inference-sdk`, this worker has no
 * provider contract to satisfy — it backs semantic memory search, so its only
 * callers are `layered-memory.ts` and the memory indexer. That is why the
 * client sits beside the worker instead of in the SDK: it owns the
 * `bge-small-en` load gate and its GPU executor slot, which are properties of
 * this provider and not of the provider surface.
 *
 * The worker entry is spawned here with `new Worker(new URL('./worker.ts',
 * import.meta.url))` rather than through an app-supplied `?worker&url`, so the
 * app never has to know where a provider package keeps its scripts. The status
 * sink is injected, because UI state belongs to the app.
 */

import { getGPUCoordinator, getGpuExecutor } from '@proj-airi/inference-sdk/coordinator'
import { GPU_PRIORITY } from '@proj-airi/inference-sdk/gpu-executor'

export const EMBEDDING_MODEL_ID = 'bge-small-en'

export type EmbeddingModelState = 'downloading' | 'ready' | 'error'

export interface EmbeddingStatusUpdate {
  state: EmbeddingModelState
  // Omitted on failure so a merged update keeps the device the load already
  // reported, exactly as the app's status store expects.
  device?: 'webgpu' | 'wasm' | 'cpu' | 'unknown'
}

export type EmbeddingStatusSink = (modelId: string, update: EmbeddingStatusUpdate) => void

export interface EmbeddingSearchHit {
  id: string
  score: number
}

export interface EmbeddingSearchDocument {
  id: string
  characterId?: string
  content: string
  kind: string
  timestamp: string
  source: string
}

export interface EmbeddingSearchResult {
  documents: EmbeddingSearchDocument[]
  queryVector: number[]
  vectorHits: EmbeddingSearchHit[]
  keywordHits: EmbeddingSearchHit[]
  temporalHits: EmbeddingSearchHit[]
}

export interface EmbeddingSearchSnapshot {
  documents: unknown[]
}

let statusSink: EmbeddingStatusSink | null = null

/**
 * Hand this provider the app's inference status store. Optional: without a sink
 * the client still works, it just reports nothing to the UI.
 */
export function configureEmbeddingStatusSink(sink: EmbeddingStatusSink | null): void {
  statusSink = sink
}

function reportStatus(update: EmbeddingStatusUpdate): void {
  statusSink?.(EMBEDDING_MODEL_ID, update)
}

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (val: unknown) => void, reject: (err: unknown) => void }>()
let isModelLoaded = false
let isModelLoading = false
let modelLoadPromise: Promise<void> | null = null

export async function getSearchWorker() {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })

    // NOTICE: A worker that fails to load (moved entry, blocked script, module
    // error) never reaches the message handler, so requests would wait forever.
    // Rejecting pending work turns the hang into a diagnosable failure; dropping
    // the handle lets the next call respawn.
    const failPending = (reason: string) => {
      const error = new Error(`search worker failed: ${reason}`)
      for (const [id, promise] of pending) {
        pending.delete(id)
        promise.reject(error)
      }
      worker = null
      isModelLoaded = false
      isModelLoading = false
      modelLoadPromise = null
    }

    // A module-load failure reports an empty message, so the type is the only clue.
    worker.addEventListener('error', event =>
      failPending(event.message || 'the worker script could not be loaded'))
    worker.addEventListener('messageerror', () =>
      failPending('the worker sent a message that could not be deserialised'))

    worker.addEventListener('message', (e) => {
      const { id, type, results, snapshot, count, error } = e.data
      const promise = pending.get(id)
      if (!promise)
        return

      if (type === 'error') {
        promise.reject(new Error(error))
      }
      else {
        switch (type) {
          case 'results':
            promise.resolve(results)
            break
          case 'snapshot':
            promise.resolve(snapshot)
            break
          case 'indexed':
            promise.resolve(count)
            break
          default:
            promise.resolve(e.data)
        }
      }
      pending.delete(id)
    })
  }
  return worker
}

// NOTICE: abortable worker RPC. ONNX embedding runs cannot be cancelled
// mid-flight inside the worker, but the caller must stop waiting on timeout/
// turn-cancel so orphan GPU work cannot pile up behind stale chat turns.
async function callWorker(type: string, payload?: unknown, signal?: AbortSignal): Promise<unknown> {
  if (signal?.aborted)
    throw new DOMException('Aborted', 'AbortError')
  const w = await getSearchWorker()
  const id = nextId++
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      pending.delete(id)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    if (signal) {
      if (signal.aborted)
        return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    pending.set(id, {
      resolve: (val: unknown) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(val)
      },
      reject: (err: unknown) => {
        signal?.removeEventListener('abort', onAbort)
        reject(err)
      },
    })
    w.postMessage({ id, type, payload })
  })
}

/**
 * Explicitly load the embedding model enqueued via the LoadQueue.
 * Establishes WebGPU device context sequentially.
 */
async function loadEmbeddingModel(): Promise<void> {
  if (isModelLoaded)
    return

  if (isModelLoading && modelLoadPromise) {
    return modelLoadPromise
  }

  isModelLoading = true
  // No device yet: the model is being fetched, and the worker is the only one that
  // knows whether the session it opens ends up on the GPU. Reporting `webgpu` here
  // made every wasm fallback show up in the UI as a GPU load.
  reportStatus({ state: 'downloading' })

  modelLoadPromise = getGpuExecutor().run(EMBEDDING_MODEL_ID, GPU_PRIORITY.BG_REMOVAL_LOAD + 1, async () => {
    try {
      const { device } = await callWorker('load-model') as { device: 'webgpu' | 'wasm' | 'cpu' }

      // Track VRAM allocation (~100 MB footprint)
      getGPUCoordinator().requestAllocation(EMBEDDING_MODEL_ID, 100 * 1024 * 1024)

      isModelLoaded = true
      reportStatus({ state: 'ready', device })
    }
    catch (error) {
      reportStatus({ state: 'error' })
      throw error
    }
    finally {
      isModelLoading = false
      modelLoadPromise = null
    }
  })

  return modelLoadPromise
}

export const searchWorker = {
  init: (snapshot?: unknown) => callWorker('init', { snapshot }),
  index: async (documents: unknown[]): Promise<number> => {
    await loadEmbeddingModel()
    return callWorker('index', { documents }) as Promise<number>
  },
  search: async (query: string, limit?: number, characterId?: string, temporalHooks?: unknown[], signal?: AbortSignal, vector?: number[]): Promise<EmbeddingSearchResult> => {
    await loadEmbeddingModel()
    return callWorker('search', {
      query,
      limit,
      characterId,
      temporalHooks,
      vector,
    }, signal) as Promise<EmbeddingSearchResult>
  },
  remove: (id: string) => callWorker('remove', { id }),
  persist: (): Promise<EmbeddingSearchSnapshot> => callWorker('persist') as Promise<EmbeddingSearchSnapshot>,
}
