import type {
  ChangeSet,
  ChangesResult,
  CommitResult,
  LimitsResult,
  ListResult,
  ReadChangesOptions,
  ReadResult,
  SnapshotResult,
} from '@proj-airi/storage-sdk/types'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

/**
 * The renderer is not allowed to choose its own handle uses. Main chooses
 * the offered namespaces and their uses before it issues a handle.
 */
export interface ElectronStorageAcquireRequest {
  namespaceId: string
}

export type ElectronStorageAcquireResult
  = | { outcome: 'ok', handleId: string }
    | { outcome: 'denied' | 'unavailable' | 'invalid-request' }

export interface ElectronStorageHandleRequest {
  handleId: string
}

export interface ElectronStorageReadRequest extends ElectronStorageHandleRequest {
  key: string
}

export interface ElectronStorageCommitRequest extends ElectronStorageHandleRequest {
  changeSet: ChangeSet
}

export interface ElectronStorageReadChangesRequest extends ElectronStorageHandleRequest {
  cursor: string
  options?: ReadChangesOptions
}

export type ElectronStorageReleaseResult
  = | { outcome: 'ok' }
    | { outcome: 'denied' | 'invalid-request' }

export const electronStorageAcquireHandle = defineInvokeEventa<
  ElectronStorageAcquireResult,
  ElectronStorageAcquireRequest
>('eventa:invoke:electron:storage:handle-acquire')

export const electronStorageReleaseHandle = defineInvokeEventa<
  ElectronStorageReleaseResult,
  ElectronStorageHandleRequest
>('eventa:invoke:electron:storage:handle-release')

export const electronStorageRead = defineInvokeEventa<
  ReadResult,
  ElectronStorageReadRequest
>('eventa:invoke:electron:storage:read')

export const electronStorageList = defineInvokeEventa<
  ListResult,
  ElectronStorageHandleRequest
>('eventa:invoke:electron:storage:list')

export const electronStorageSnapshot = defineInvokeEventa<
  SnapshotResult,
  ElectronStorageHandleRequest
>('eventa:invoke:electron:storage:snapshot')

export const electronStorageCommit = defineInvokeEventa<
  CommitResult,
  ElectronStorageCommitRequest
>('eventa:invoke:electron:storage:commit')

export const electronStorageClear = defineInvokeEventa<
  CommitResult,
  ElectronStorageHandleRequest
>('eventa:invoke:electron:storage:clear')

export const electronStorageReadChanges = defineInvokeEventa<
  ChangesResult,
  ElectronStorageReadChangesRequest
>('eventa:invoke:electron:storage:read-changes')

export const electronStorageLimits = defineInvokeEventa<
  LimitsResult,
  ElectronStorageHandleRequest
>('eventa:invoke:electron:storage:limits')

/** Notification only; a consumer still reads history with its own cursor. */
export const electronStorageHandleChanged = defineEventa<{ handleId: string }>(
  'eventa:event:electron:storage:handle-changed',
)
