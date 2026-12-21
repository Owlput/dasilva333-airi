import type {
  ChangeSet,
  ChangesResult,
  CommitResult,
  LimitsResult,
  ListResult,
  ReadChangesOptions,
  ReadResult,
  SnapshotResult,
  StorageHandle,
  StorageHost,
  StorageUse,
} from '@proj-airi/storage-sdk'

import type {
  ElectronStorageAcquireResult,
  ElectronStorageReleaseResult,
} from '../../../shared/storage-eventa'
import type { StorageHandlerControl } from './handlers'

import { randomUUID } from 'node:crypto'

import { StorageHostError } from '@proj-airi/storage-sdk'

/** Main chooses the namespace, uses and (optionally) the secure key. None of this comes from renderer. */
export interface StorageNamespaceOffer {
  namespaceId: string
  uses: readonly StorageUse[]
  retention?: number | null
  /** Main-only secret, used to open the namespace. Never sent over IPC. */
  secureKey?: Uint8Array
}

export interface StorageHandleRegistryOptions {
  host: StorageHost
  /** SDK backend name in the host, e.g. `filesystem` in Electron main. */
  backend: string
  offers: readonly StorageNamespaceOffer[]
  notify: (windowId: string, handleId: string) => void
  createHandleId?: () => string
}

export interface StorageHandleRegistry extends StorageHandlerControl {
  /** Open (or create) every offered namespace once. */
  openNamespaces: () => Promise<void>
  /** The window is gone: revoke every handle it owns. */
  dropWindow: (windowId: string) => void
  /** Shutdown: revoke every handle. */
  close: () => void
}

interface IssuedHandle {
  handleId: string
  windowId: string
  handle: StorageHandle
  stopObserving?: () => void
}

function failedFor(error: unknown): ElectronStorageAcquireResult {
  if (error instanceof StorageHostError && error.code === 'invalid-request')
    return { outcome: 'invalid-request' }
  return { outcome: 'unavailable' }
}

export function createStorageHandleRegistry(options: StorageHandleRegistryOptions): StorageHandleRegistry {
  const { host, backend, offers, notify } = options
  const createHandleId = options.createHandleId ?? randomUUID
  const issued = new Map<string, IssuedHandle>()
  let opened = false

  function revoke(entry: IssuedHandle): void {
    entry.stopObserving?.()
    entry.stopObserving = undefined
    host.revokeHandle(entry.handle)
    issued.delete(entry.handleId)
  }

  async function openNamespaces(): Promise<void> {
    if (opened)
      return
    for (const offer of offers) {
      try {
        await host.openNamespace({ id: offer.namespaceId, backend })
        if (offer.secureKey) {
          const unlocked = await host.unlock(offer.namespaceId, offer.secureKey)
          if (!unlocked)
            throw new Error(`The offered secure namespace could not be unlocked: ${offer.namespaceId}`)
        }
      }
      catch (error) {
        if (!(error instanceof StorageHostError) || error.code !== 'namespace-not-found')
          throw error
        await host.createNamespace({
          id: offer.namespaceId,
          backend,
          retention: offer.retention,
          secure: offer.secureKey
            ? { key: offer.secureKey }
            : undefined,
        })
      }
    }
    opened = true
  }

  function ownedHandle(windowId: string, handleId: string): IssuedHandle | undefined {
    const entry = issued.get(handleId)
    return entry && entry.windowId === windowId
      ? entry
      : undefined
  }

  return {
    openNamespaces,

    async acquireHandle(windowId, namespaceId) {
      const offer = offers.find(entry => entry.namespaceId === namespaceId)
      if (!offer)
        return { outcome: 'denied' }
      let handle: StorageHandle
      try {
        handle = host.issueHandle(namespaceId, offer.uses)
      }
      catch (error) {
        return failedFor(error)
      }
      const handleId = createHandleId()
      const entry: IssuedHandle = { handleId, windowId, handle }
      if (offer.uses.includes('observe')) {
        entry.stopObserving = handle.subscribe(() => {
          try {
            notify(windowId, handleId)
          }
          catch {
            // A closed window must not turn a committed change into a failed commit.
          }
        })
      }
      issued.set(handleId, entry)
      return { outcome: 'ok', handleId }
    },

    async releaseHandle(windowId, handleId): Promise<ElectronStorageReleaseResult> {
      const entry = ownedHandle(windowId, handleId)
      if (!entry)
        return { outcome: 'denied' }
      revoke(entry)
      return { outcome: 'ok' }
    },

    async read(windowId, handleId, key): Promise<ReadResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.read(key)
        : { outcome: 'denied' }
    },

    async list(windowId, handleId): Promise<ListResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.list()
        : { outcome: 'denied' }
    },

    async snapshot(windowId, handleId): Promise<SnapshotResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.snapshot()
        : { outcome: 'denied' }
    },

    async commit(windowId, handleId, changeSet: ChangeSet): Promise<CommitResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.commit(changeSet)
        : { outcome: 'denied' }
    },

    async clear(windowId, handleId): Promise<CommitResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.clear()
        : { outcome: 'denied' }
    },

    async readChanges(windowId, handleId, cursor, readOptions?: ReadChangesOptions): Promise<ChangesResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.readChanges(cursor, readOptions)
        : { outcome: 'denied' }
    },

    async limits(windowId, handleId): Promise<LimitsResult> {
      const entry = ownedHandle(windowId, handleId)
      return entry
        ? entry.handle.limits()
        : { outcome: 'denied' }
    },

    dropWindow(windowId) {
      for (const entry of [
        ...issued.values(),
      ]) {
        if (entry.windowId === windowId)
          revoke(entry)
      }
    },

    close() {
      for (const entry of [
        ...issued.values(),
      ])
        revoke(entry)
    },
  }
}
