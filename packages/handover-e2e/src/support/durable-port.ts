/**
 * A durable implementation of the CONTRACT's `HostStorageInterface` over raw IndexedDB.
 *
 * This is the view a driver sees inside `services.storage` (packages/stage-renderer-sdk
 * `contract/host-services.ts`): JSON values, raw bytes that MUST come back as `Uint8Array`
 * (a base64 round trip silently inflates a 27 MB model), a key scan, and a window-local
 * `watch`. The lane writes it because the law is driver-side only: the driver is judged at
 * its interface, so the test implements the interface — nothing from the SDK's in-process
 * host, nothing from any application storage twin. Real IndexedDB, because "the driver
 * survives restart" is only worth proving against the medium the user's browser is.
 *
 * Deliberately dependency-free: raw `indexedDB`, no unstorage, no app module.
 */

import type { HostStorageInterface, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

interface Entry {
  json?: unknown
  bytes?: ArrayBuffer
}

const STORE = 'kv'

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error(`[handover-e2e] IndexedDB \`${name}\` open blocked`))
  })
}

export function createIdbHostStorage(name: string): HostStorageInterface {
  let db: Promise<IDBDatabase> | undefined

  const store = async (mode: IDBTransactionMode) => (await (db ??= openDb(name))).transaction(STORE, mode).objectStore(STORE)

  // `watch` is defined by the contract as "this window's writes"; the lane has one window per
  // instance, so a local registry is the whole honest implementation.
  const watchers = new Map<string, Set<(value: unknown) => void>>()
  const notify = (key: string, value: unknown) => watchers.get(key)?.forEach(handler => handler(value))

  const read = async (key: string): Promise<Entry | undefined> => {
    const kv = await store('readonly')
    return new Promise<Entry | undefined>((resolve, reject) => {
      const req = kv.get(key)
      req.onsuccess = () => resolve(req.result as Entry | undefined)
      req.onerror = () => reject(req.error)
    })
  }
  const write = async (key: string, entry: Entry) => {
    const kv = await store('readwrite')
    await new Promise<void>((resolve, reject) => {
      const req = kv.put(entry, key)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  }

  return {
    async get<T>(key: string) {
      const entry = await read(key)
      return entry && 'json' in entry
        ? entry.json as T
        : undefined
    },
    async set<T>(key: string, value: T) {
      await write(key, { json: value })
      notify(key, value)
    },
    async getBytes(key: string) {
      const entry = await read(key)
      return entry?.bytes
        ? new Uint8Array(entry.bytes)
        : undefined
    },
    async setBytes(key: string, bytes: Uint8Array) {
      // Store the backing buffer; a `Uint8Array` structured-clones identically, and `getBytes`
      // hands back a fresh view either way — the raw pair never round-trips through JSON.
      await write(key, { bytes: bytes.slice().buffer })
      notify(key, bytes)
    },
    async remove(key: string) {
      const kv = await store('readwrite')
      await new Promise<void>((resolve, reject) => {
        const req = kv.delete(key)
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
      })
      notify(key, undefined)
    },
    async keys() {
      const kv = await store('readonly')
      return new Promise<string[]>((resolve, reject) => {
        const found: string[] = []
        const req = kv.openKeyCursor()
        req.onsuccess = () => {
          const cursor = req.result
          if (!cursor) {
            resolve(found)
            return
          }
          found.push(String(cursor.key))
          cursor.continue()
        }
        req.onerror = () => reject(req.error)
      })
    },
    watch<T>(key: string, handler: (value: T | undefined) => void): Unsubscribe {
      const set = watchers.get(key) ?? new Set()
      set.add(handler as (value: unknown) => void)
      watchers.set(key, set)
      return () => set.delete(handler as (value: unknown) => void)
    },
  }
}

/** The lane's cleanup, before AND after: the store never outlives the file. */
export async function deleteIdbHostStorage(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
    req.onblocked = () => resolve() // nothing else in this iframe holds it; a stale handle must not hang cleanup
  })
}
