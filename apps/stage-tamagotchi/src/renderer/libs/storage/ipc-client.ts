import type { EventContext } from '@moeru/eventa'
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
  StorageObserver,
} from '@proj-airi/storage-sdk/types'

import type { ElectronStorageAcquireResult } from '../../../shared/storage-eventa'

import { defineInvoke } from '@moeru/eventa'

import {
  electronStorageAcquireHandle,
  electronStorageClear,
  electronStorageCommit,
  electronStorageHandleChanged,
  electronStorageLimits,
  electronStorageList,
  electronStorageRead,
  electronStorageReadChanges,
  electronStorageReleaseHandle,
  electronStorageSnapshot,
} from '../../../shared/storage-eventa'

export type StorageIpcContext<EmitOptions = unknown> = EventContext<unknown, EmitOptions>

/** A StorageHandle whose calls go to the main-process host. */
export interface RendererStorageHandle extends StorageHandle {
  readonly handleId: string
  /** Drop this renderer's capability. Idempotent; a denied release returns false. */
  release: () => Promise<boolean>
}

export type RendererStorageAcquireResult
  = | { outcome: 'ok', handle: RendererStorageHandle }
    | Extract<ElectronStorageAcquireResult, { outcome: 'denied' | 'unavailable' | 'invalid-request' }>

export interface RendererStorageClient {
  acquire: (namespaceId: string) => Promise<RendererStorageAcquireResult>
}

/**
 * The renderer never receives a StorageHandle. It receives a handle id and
 * sends that id with each invoke; main checks the sender's ownership.
 */
export function createRendererStorageClient<EmitOptions>(context: StorageIpcContext<EmitOptions>): RendererStorageClient {
  const acquire = defineInvoke(context, electronStorageAcquireHandle)
  return {
    async acquire(namespaceId): Promise<RendererStorageAcquireResult> {
      const result = await acquire({ namespaceId })
      if (result.outcome !== 'ok')
        return result
      return {
        outcome: 'ok',
        handle: createRendererStorageHandle(context, result.handleId),
      }
    },
  }
}

export function createRendererStorageHandle<EmitOptions>(context: StorageIpcContext<EmitOptions>, handleId: string): RendererStorageHandle {
  const readInvoke = defineInvoke(context, electronStorageRead)
  const listInvoke = defineInvoke(context, electronStorageList)
  const snapshotInvoke = defineInvoke(context, electronStorageSnapshot)
  const commitInvoke = defineInvoke(context, electronStorageCommit)
  const clearInvoke = defineInvoke(context, electronStorageClear)
  const readChangesInvoke = defineInvoke(context, electronStorageReadChanges)
  const limitsInvoke = defineInvoke(context, electronStorageLimits)
  const releaseInvoke = defineInvoke(context, electronStorageReleaseHandle)

  const listeners = new Set<StorageObserver>()
  let stopListening: (() => void) | undefined
  let released = false

  const subscribe = (listener: StorageObserver): (() => void) => {
    if (released)
      throw new Error('Cannot subscribe through a released storage handle')
    listeners.add(listener)
    if (!stopListening) {
      stopListening = context.on(electronStorageHandleChanged, (event) => {
        if (event?.body?.handleId !== handleId)
          return
        for (const current of [...listeners])
          current()
      })
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        stopListening?.()
        stopListening = undefined
      }
    }
  }

  return {
    handleId,
    read: (key: string): Promise<ReadResult> => readInvoke({ handleId, key }),
    list: (): Promise<ListResult> => listInvoke({ handleId }),
    snapshot: (): Promise<SnapshotResult> => snapshotInvoke({ handleId }),
    commit: (changeSet: ChangeSet): Promise<CommitResult> => commitInvoke({ handleId, changeSet }),
    clear: (): Promise<CommitResult> => clearInvoke({ handleId }),
    readChanges: (cursor: string, options?: ReadChangesOptions): Promise<ChangesResult> =>
      readChangesInvoke({
        handleId,
        cursor,
        ...(options
          ? { options }
          : {}),
      }),
    limits: (): Promise<LimitsResult> => limitsInvoke({ handleId }),
    subscribe,
    async release() {
      if (released)
        return true
      const result = await releaseInvoke({ handleId })
      if (result.outcome !== 'ok')
        return false
      released = true
      listeners.clear()
      stopListening?.()
      stopListening = undefined
      return true
    },
  }
}
