import type {
  BackendClearRequest,
  BackendCommitRequest,
  BackendHistoryEntry,
  BackendRecord,
  BackendState,
  StorageBackend,
  StorageLimits,
} from '@proj-airi/storage-sdk'

import { errorMessageFrom } from '@moeru/std'
import {
  applyBackendClear,
  applyBackendCommit,
  cloneBackendState,
  createRecordMap,
  StorageBackendError,
  validateBackendStateLimits,
} from '@proj-airi/storage-sdk'

const DEFAULT_DATABASE_NAME = 'airi-storage-sdk'
const STORE_NAME = 'namespaces'

export interface IndexedDbBackendOptions {
  databaseName?: string
  indexedDB?: IDBFactory
  maxRecordBytes?: number | null
  maxChangeSetBytes?: number | null
  capacityBytes?: number | null
  available?: boolean
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function corrupt(message: string): never {
  throw new StorageBackendError('corrupt', message)
}

function requireInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    corrupt(`The stored namespace field is not a non-negative integer: ${field}`)
  return value
}

function requireBytes(value: unknown, field: string): Uint8Array {
  if (!(value instanceof Uint8Array))
    corrupt(`The stored namespace field is not a byte array: ${field}`)
  return value
}

function validateStoredState(value: unknown): BackendState {
  if (!isObject(value))
    corrupt('The stored namespace state is not an object')

  const sequence = requireInteger(value.sequence, 'sequence')
  const historyFloor = requireInteger(value.historyFloor, 'historyFloor')
  if (value.retention !== null && (typeof value.retention !== 'number' || !Number.isInteger(value.retention) || value.retention < 0))
    corrupt('The stored namespace retention is invalid')

  if (!isObject(value.records) || !isObject(value.meta) || !Array.isArray(value.history))
    corrupt('The stored namespace state has missing maps')

  const records = createRecordMap<BackendRecord>()
  for (const [key, raw] of Object.entries(value.records)) {
    if (!isObject(raw) || (raw.value !== null && !(raw.value instanceof Uint8Array)) || typeof raw.revision !== 'string')
      corrupt('The stored record is invalid')
    records[key] = {
      value: raw.value === null
        ? null
        : raw.value.slice(),
      revision: raw.revision,
      sequence: requireInteger(raw.sequence, `records.${key}.sequence`),
    }
  }

  const history: BackendHistoryEntry[] = []
  for (const raw of value.history) {
    if (!isObject(raw) || !Array.isArray(raw.recordEntries))
      corrupt('The stored change record is invalid')
    const recordEntries = raw.recordEntries.map(entry => requireBytes(entry, 'recordEntries').slice())
    history.push({
      sequence: requireInteger(raw.sequence, 'history.sequence'),
      recordEntries,
    })
  }

  const meta = createRecordMap<Uint8Array>()
  for (const [key, raw] of Object.entries(value.meta))
    meta[key] = requireBytes(raw, `meta.${key}`).slice()

  return {
    sequence,
    records,
    history,
    historyFloor,
    meta,
    retention: value.retention,
  }
}

function toBackendError(error: unknown): StorageBackendError {
  if (error instanceof StorageBackendError)
    return error
  const name = typeof DOMException !== 'undefined' && error instanceof DOMException
    ? error.name
    : undefined
  if (name === 'QuotaExceededError')
    return new StorageBackendError('capacity-exceeded', 'The IndexedDB quota was exceeded')
  return new StorageBackendError('unavailable', errorMessageFrom(error) ?? (String(error)))
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('The IndexedDB request failed'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error('The IndexedDB transaction failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('The IndexedDB transaction was aborted'))
  })
}

export function createIndexedDbBackend(options: IndexedDbBackendOptions = {}): StorageBackend {
  const databaseName = options.databaseName ?? DEFAULT_DATABASE_NAME
  const provider = options.indexedDB ?? (typeof indexedDB === 'undefined'
    ? undefined
    : indexedDB)
  const limits: StorageLimits = {
    maxRecordBytes: options.maxRecordBytes ?? null,
    maxChangeSetBytes: options.maxChangeSetBytes ?? null,
    capacityBytes: options.capacityBytes ?? null,
    available: options.available ?? true,
  }

  let databasePromise: Promise<IDBDatabase> | undefined

  async function getDatabase(): Promise<IDBDatabase> {
    if (!provider)
      throw new StorageBackendError('unavailable', 'IndexedDB is not available in this host')
    if (!databasePromise) {
      databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        let request: IDBOpenDBRequest
        try {
          request = provider.open(databaseName, 1)
        }
        catch (error) {
          reject(toBackendError(error))
          return
        }
        request.onupgradeneeded = () => {
          const database = request.result
          if (!database.objectStoreNames.contains(STORE_NAME))
            database.createObjectStore(STORE_NAME)
        }
        request.onerror = () => reject(toBackendError(request.error ?? new Error('The IndexedDB database could not be opened')))
        request.onblocked = () => reject(new StorageBackendError('unavailable', 'The IndexedDB database open was blocked'))
        request.onsuccess = () => resolve(request.result)
      }).catch((error) => {
        databasePromise = undefined
        throw toBackendError(error)
      })
    }
    return databasePromise
  }

  function assertAvailable(): void {
    if (!limits.available)
      throw new StorageBackendError('unavailable', 'The IndexedDB backend is unavailable')
  }

  function assertStateFits(state: BackendState): void {
    const issue = validateBackendStateLimits(state, limits)
    if (issue)
      throw new StorageBackendError(issue, `The state does not fit the IndexedDB backend limits: ${issue}`)
  }

  async function readState(namespaceId: string): Promise<BackendState> {
    assertAvailable()
    const database = await getDatabase()
    let raw: unknown
    try {
      const transaction = database.transaction(STORE_NAME, 'readonly')
      raw = await requestResult(transaction.objectStore(STORE_NAME).get(namespaceId))
    }
    catch (error) {
      throw toBackendError(error)
    }
    if (raw === undefined)
      throw new StorageBackendError('namespace-missing', `No namespace exists with id: ${namespaceId}`)
    return validateStoredState(raw)
  }

  async function mutate<T>(work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const database = await getDatabase()
    let transaction: IDBTransaction
    try {
      transaction = database.transaction(STORE_NAME, 'readwrite')
    }
    catch (error) {
      throw toBackendError(error)
    }

    try {
      const result = await work(transaction.objectStore(STORE_NAME))
      await transactionDone(transaction)
      return result
    }
    catch (error) {
      try {
        transaction.abort()
      }
      catch {
        // The transaction already finished; the original failure is the useful one.
      }
      throw toBackendError(error)
    }
  }

  return {
    async limits() {
      return { ...limits }
    },

    async createNamespace(namespaceId, state) {
      assertAvailable()
      const stored = cloneBackendState(state)
      assertStateFits(stored)
      await mutate(async (store) => {
        const existing = await requestResult(store.get(namespaceId))
        if (existing !== undefined)
          throw new StorageBackendError('namespace-exists', `A namespace already exists with id: ${namespaceId}`)
        await requestResult(store.put(stored, namespaceId))
      })
    },

    readState,

    async writeState(namespaceId, state) {
      assertAvailable()
      const stored = cloneBackendState(state)
      assertStateFits(stored)
      await mutate(async (store) => {
        const existing = await requestResult(store.get(namespaceId))
        if (existing === undefined)
          throw new StorageBackendError('namespace-missing', `No namespace exists with id: ${namespaceId}`)
        await requestResult(store.put(stored, namespaceId))
      })
    },

    async deleteNamespace(namespaceId) {
      await mutate(async (store) => {
        await requestResult(store.delete(namespaceId))
      })
    },

    async commit(namespaceId: string, request: BackendCommitRequest) {
      return mutate(async (store) => {
        const raw = await requestResult(store.get(namespaceId))
        if (raw === undefined)
          throw new StorageBackendError('namespace-missing', `No namespace exists with id: ${namespaceId}`)
        const application = applyBackendCommit(validateStoredState(raw), request, limits)
        if (application.result.outcome === 'committed')
          await requestResult(store.put(application.state, namespaceId))
        return application.result
      })
    },

    async clear(namespaceId: string, request: BackendClearRequest) {
      return mutate(async (store) => {
        const raw = await requestResult(store.get(namespaceId))
        if (raw === undefined)
          throw new StorageBackendError('namespace-missing', `No namespace exists with id: ${namespaceId}`)
        const application = applyBackendClear(validateStoredState(raw), request, limits)
        if (application.result.outcome === 'committed')
          await requestResult(store.put(application.state, namespaceId))
        return application.result
      })
    },

    async close() {
      if (!databasePromise)
        return
      const database = await databasePromise.catch(() => undefined)
      database?.close()
      databasePromise = undefined
    },
  }
}
