/**
 * Model-store implementations for the two platforms this repo runs on, written
 * generically: every name, directory and glob is a caller-supplied option, so
 * this module still knows no provider and no layout.
 *
 * The SDK owns these because *two* downstreams need the same code — a browser
 * host registering the scopes its settings pages report, and a test lane
 * registering the scope it asserts on. A cache is a cache: `match` answers "not
 * here" instead of throwing, a refusal is reported as empty, and nothing here
 * decides what should be cached.
 *
 * A store that has no platform support (OPFS under Node, Cache Storage in a
 * worker-less test) degrades to "empty" rather than failing at construction, so
 * a host can register its full set unconditionally.
 */

import type { ModelSelector, ModelStore } from './cache-contract'

import { cacheKeyForModel } from './cache-key'
import { getNativeModelCache } from './runtime'

function hasCacheStorage(): boolean {
  return typeof caches !== 'undefined'
}

async function opfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory)
    return null
  try {
    return await navigator.storage.getDirectory()
  }
  catch {
    return null
  }
}

async function opfsDirectory(name: string): Promise<FileSystemDirectoryHandle | null> {
  const root = await opfsRoot()
  if (!root)
    return null
  try {
    return await root.getDirectoryHandle(name, { create: false })
  }
  catch {
    return null
  }
}

function selectorMatches(selector: ModelSelector, url: string): boolean {
  return typeof selector === 'function' ? selector(url) : url.includes(selector)
}

/** Bytes of one Cache Storage scope, read from `content-length` where present. */
async function measureCache(cacheName: string): Promise<number> {
  if (!hasCacheStorage())
    return 0
  try {
    const cache = await caches.open(cacheName)
    let total = 0
    for (const request of await cache.keys()) {
      const response = await cache.match(request)
      if (!response)
        continue
      const contentLength = Number(response.headers.get('content-length'))
      total += Number.isFinite(contentLength) && contentLength > 0
        ? contentLength
        : (await response.blob()).size
    }
    return total
  }
  catch {
    return 0
  }
}

/** Cached request URLs in one scope, or none when Cache Storage is absent. */
async function cachedUrls(cacheName: string): Promise<string[]> {
  if (!hasCacheStorage())
    return []
  try {
    const cache = await caches.open(cacheName)
    return (await cache.keys()).map(request => request.url)
  }
  catch {
    return []
  }
}

/**
 * A model that is only usable once every one of its files is present.
 *
 * Data rather than code, because this is a per-model fact and the store is
 * otherwise generic: a partial download must not report the model as cached.
 */
export interface ShardRequirement {
  /** Substring of the model id this applies to. */
  modelId: string
  /** File-name fragments that must all appear among the cached keys. */
  shards: ReadonlyArray<string>
}

export interface CacheStorageStoreOptions {
  id: string
  cacheName: string
  owns: (modelId: string) => boolean
  /** True for a scope that holds one model whole: any entry means "cached". */
  wholeCache?: boolean
  /** Files a multi-shard model must all have before it counts as cached. */
  requiredShards?: ReadonlyArray<ShardRequirement>
}

/** A store over one Cache Storage scope. */
export function createCacheStorageStore(options: CacheStorageStoreOptions): ModelStore {
  const { id, cacheName, owns, wholeCache = false, requiredShards = [] } = options

  async function clear(selector?: ModelSelector): Promise<void> {
    if (!hasCacheStorage())
      return
    try {
      const cache = await caches.open(cacheName)
      if (!selector || wholeCache) {
        await caches.delete(cacheName)
        return
      }
      for (const request of await cache.keys()) {
        if (selectorMatches(selector, request.url))
          await cache.delete(request)
      }
    }
    catch {
      // A cache that cannot be opened is already clear enough.
    }
  }

  return {
    id,
    owns,
    measure: () => measureCache(cacheName),
    async has(modelId) {
      const urls = await cachedUrls(cacheName)
      if (urls.length === 0)
        return false
      if (wholeCache)
        return true

      const requirement = requiredShards.find(entry => modelId.includes(entry.modelId))
      if (!requirement)
        return urls.some(url => url.includes(modelId))

      // NOTICE: moondream2 is a multi-shard VLM (~1.1 GB). "Any URL contains
      // moondream2" reports a partial download — a config file, two of three
      // shards — as cached, which then fails at load. Require every shard.
      return requirement.shards.every(shard => urls.some(url => url.includes(shard)))
    },
    clear,
    async match(url) {
      if (!hasCacheStorage())
        return undefined
      try {
        return await (await caches.open(cacheName)).match(url)
      }
      catch {
        return undefined
      }
    },
    async put(url, response) {
      if (!hasCacheStorage())
        return
      try {
        await (await caches.open(cacheName)).put(url, response)
      }
      catch {
        // Callers treat the cache as best-effort: the bytes they have are enough.
      }
    },
  }
}

/** Bytes held by an OPFS directory tree, read file by file. */
async function measureDirectory(directory: FileSystemDirectoryHandle): Promise<number> {
  let total = 0
  for await (const entry of directory.values()) {
    if (entry.kind === 'file')
      total += (await (entry as FileSystemFileHandle).getFile()).size
    else
      total += await measureDirectory(entry as FileSystemDirectoryHandle)
  }
  return total
}

async function removeOpfsDirectory(directory: string): Promise<void> {
  const root = await opfsRoot()
  if (!root)
    return
  try {
    await root.removeEntry(directory, { recursive: true })
  }
  catch {
    // Nothing to remove.
  }
}

export interface OpfsStoreOptions {
  id: string
  directory: string
  owns: (modelId: string) => boolean
}

/**
 * A single-slot OPFS store: either the directory holds a checkpoint or it does
 * not. It cannot answer per model, because its files are named by the writer,
 * not by URL.
 */
export function createOpfsStore(options: OpfsStoreOptions): ModelStore {
  const { id, directory, owns } = options

  return {
    id,
    owns,
    async measure() {
      const dir = await opfsDirectory(directory)
      if (!dir)
        return 0
      try {
        return await measureDirectory(dir)
      }
      catch {
        return 0
      }
    },
    async has() {
      const dir = await opfsDirectory(directory)
      if (!dir)
        return false
      try {
        for await (const entry of dir.values()) {
          if (entry.kind === 'file')
            return true
        }
        return false
      }
      catch {
        return false
      }
    },
    clear: () => removeOpfsDirectory(directory),
  }
}

export interface WebRwkvStoreOptions {
  /** The single-checkpoint OPFS slot. */
  directory: string
  /** The model id that means "whatever checkpoint the slot holds". */
  slotModelId: string
}

/**
 * The Web-RWKV cache: one slot, addressed by the hash of a model URL.
 *
 * Unlike {@link createOpfsStore} this one is per model — a widget row asks about
 * a URL and expects the specific cache entry, not just "something is there".
 */
export function createWebRwkvStore(options: WebRwkvStoreOptions): ModelStore {
  const { directory, slotModelId } = options

  return {
    id: slotModelId,
    owns: (modelId: string) => modelId === slotModelId || modelId.startsWith('http'),
    async measure() {
      const dir = await opfsDirectory(directory)
      if (!dir)
        return 0
      try {
        return await measureDirectory(dir)
      }
      catch {
        return 0
      }
    },
    async has(modelId) {
      const dir = await opfsDirectory(directory)
      if (!dir)
        return false
      if (!modelId.startsWith('http')) {
        try {
          for await (const entry of dir.values()) {
            if (entry.kind === 'file' && /\.(?:f16|prefab)cache$/.test(entry.name))
              return true
          }
          return false
        }
        catch {
          return false
        }
      }
      const key = await cacheKeyForModel(modelId)
      try {
        await dir.getFileHandle(`${key}.f16cache`, { create: false })
        return true
      }
      catch {
        try {
          await dir.getFileHandle(`${key}.prefabcache`, { create: false })
          return true
        }
        catch {
          return false
        }
      }
    },
    clear: () => removeOpfsDirectory(directory),
  }
}

export interface WebLlmStoreOptions {
  /** The scoped Cache Storage names WebLLM writes weights, libraries and config into. */
  cacheNames: ReadonlyArray<string>
  /** The model id the settings row asks about. */
  modelId: string
}

/** WebLLM writes to Cache Storage and records its URL index in IndexedDB. */
async function webLlmIndexedDbRows(databaseName: string): Promise<number> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function')
    return 0
  try {
    const names = await indexedDB.databases()
    if (!names.some(database => database.name === databaseName))
      return 0

    const db = await new Promise<IDBDatabase | null>((resolve) => {
      const request = indexedDB.open(databaseName)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    })
    if (!db)
      return 0

    if (!db.objectStoreNames.contains('urls')) {
      db.close()
      return 0
    }
    const count = await new Promise<number>((resolve) => {
      const request = db.transaction('urls', 'readonly').objectStore('urls').count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(0)
    })
    db.close()
    return count
  }
  catch {
    return 0
  }
}

export function createWebLlmStore(options: WebLlmStoreOptions): ModelStore {
  const { cacheNames, modelId } = options

  return {
    id: modelId,
    owns: candidate => candidate === modelId,
    async measure() {
      let total = 0
      for (const name of cacheNames)
        total += await measureCache(name)
      return total
    },
    async has() {
      for (const name of cacheNames) {
        if ((await cachedUrls(name)).length > 0)
          return true
      }
      return (await webLlmIndexedDbRows(cacheNames[0])) > 0
    },
    async clear() {
      for (const name of cacheNames) {
        if (hasCacheStorage()) {
          try {
            await caches.delete(name)
          }
          catch {
            // Already gone.
          }
        }
        if (typeof indexedDB !== 'undefined') {
          try {
            indexedDB.deleteDatabase(name)
          }
          catch {
            // Already gone.
          }
        }
      }
    },
  }
}

export interface NativeStoreOptions {
  id?: string
  /** Substrings of the model ids the platform plugin holds. */
  markers: ReadonlyArray<string>
}

/** The platform-native cache, reached through the host-injected bridge. */
export function createNativeStore(options: NativeStoreOptions): ModelStore {
  const { id = 'native', markers } = options

  return {
    id,
    owns: modelId => markers.some(marker => modelId.includes(marker)),
    async measure() {
      try {
        return (await getNativeModelCache()?.list())?.totalSizeBytes ?? 0
      }
      catch {
        return 0
      }
    },
    async has(modelId) {
      try {
        const listed = await getNativeModelCache()?.list()
        const sanitized = modelId.replace(/\//g, '_')
        return (listed?.models ?? []).some(entry =>
          entry.modelId.includes(sanitized)
          || entry.modelId.includes(modelId)
          || entry.filePath?.includes(sanitized) === true)
      }
      catch {
        return false
      }
    },
    async clear(selector) {
      const bridge = getNativeModelCache()
      if (!bridge)
        return
      try {
        const listed = await bridge.list()
        const wanted = typeof selector === 'string' ? selector : undefined
        for (const entry of listed.models) {
          if (!wanted || entry.modelId.includes(wanted))
            await bridge.delete(entry.modelId)
        }
      }
      catch {
        // A platform that refuses leaves its bytes; the caller retries.
      }
    },
  }
}
