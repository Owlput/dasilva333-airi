import type { StorageValue, TransactionOptions } from 'unstorage'

import indexedDbDriver from 'unstorage/drivers/indexedb'
import memoryDriver from 'unstorage/drivers/memory'

import { createStorage } from 'unstorage'

export const storage = createStorage({
  driver: memoryDriver(),
})

const isIndexedDbAvailable = typeof indexedDB !== 'undefined'
// unstorage 2 imports idb-keyval dynamically, and Vite cannot resolve that bare import at runtime. Handing over
// the loader keeps the dependency visible to the bundler (and every IndexedDB-backed store, including the web
// model-driver host, working).
const idbKeyval = () => import('idb-keyval')
storage.mount('local', isIndexedDbAvailable
  ? indexedDbDriver({ base: 'airi-local', lib: idbKeyval })
  : memoryDriver())
storage.mount('outbox', isIndexedDbAvailable
  ? indexedDbDriver({ base: 'airi-sync-queue', lib: idbKeyval })
  : memoryDriver())

// Exportable state to bypass outbox enqueuing during remote reconciliation imports
export const storageState = {
  isImportingRemoteData: false,
}

// Sync queue helper
async function enqueueSync(key: string, action: 'upsert' | 'delete') {
  if (storageState.isImportingRemoteData)
    return
  if (typeof window !== 'undefined' && localStorage.getItem('settings/sync/enabled') !== 'true')
    return
  if (!key.startsWith('local:'))
    return
  if (key.startsWith('local:sync-metadata'))
    return // Skip metadata keys

  const keyWithoutPrefix = key.replace('local:', '')

  try {
    // 1. Update/remove local modification timestamp
    const timestampKey = `local:sync-metadata/timestamps/${keyWithoutPrefix}`
    const now = Date.now()
    if (action === 'upsert') {
      await storage.setItemRaw(timestampKey, now)
    }
    else {
      await storage.removeItem(timestampKey)
    }

    // 2. Queue in outbox
    const syncKey = `outbox:queue/${keyWithoutPrefix}`
    await storage.setItemRaw(syncKey, {
      key,
      action,
      timestamp: now,
    })
  }
  catch (err) {
    console.error(`[StorageSync] Failed to enqueue sync for ${key}:`, err)
  }
}

// Wrap setItem to intercept writes
const orgSetItem = storage.setItem
storage.setItem = async function (key: string, value: StorageValue, opts?: TransactionOptions) {
  const res = await orgSetItem.call(this, key, value, opts)
  await enqueueSync(key, 'upsert')
  return res
}

// Wrap setItemRaw to intercept raw writes
const orgSetItemRaw = storage.setItemRaw
storage.setItemRaw = async function (key: string, value: unknown, opts?: TransactionOptions) {
  const res = await orgSetItemRaw.call(this, key, value, opts)
  await enqueueSync(key, 'upsert')
  return res
}

// Wrap removeItem to intercept deletes
const orgRemoveItem = storage.removeItem
storage.removeItem = async function (key: string, opts?: TransactionOptions & { removeMeta?: boolean }) {
  const res = await orgRemoveItem.call(this, key, opts)
  await enqueueSync(key, 'delete')
  return res
}
