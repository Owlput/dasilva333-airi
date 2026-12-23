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
} from '@proj-airi/storage-sdk/types'

import type {
  ElectronStorageAcquireResult,
  ElectronStorageReleaseResult,
} from '../../../shared/storage-eventa'

import { defineInvokeHandler } from '@moeru/eventa'

import {
  electronStorageAcquireHandle,
  electronStorageClear,
  electronStorageCommit,
  electronStorageLimits,
  electronStorageList,
  electronStorageRead,
  electronStorageReadChanges,
  electronStorageReleaseHandle,
  electronStorageSnapshot,
} from '../../../shared/storage-eventa'

/** The window an invoke came from. Never read from the request payload. */
export interface StorageInvokeSender {
  windowId: string
  tag: number
}

/**
 * Handle operations take the acting window so the registry can check ownership.
 * The renderer-facing request only carries a handle id.
 */
export interface StorageHandlerControl {
  acquireHandle: (windowId: string, namespaceId: string) => Promise<ElectronStorageAcquireResult>
  releaseHandle: (windowId: string, handleId: string) => Promise<ElectronStorageReleaseResult>
  read: (windowId: string, handleId: string, key: string) => Promise<ReadResult>
  list: (windowId: string, handleId: string) => Promise<ListResult>
  snapshot: (windowId: string, handleId: string) => Promise<SnapshotResult>
  commit: (windowId: string, handleId: string, changeSet: ChangeSet) => Promise<CommitResult>
  clear: (windowId: string, handleId: string) => Promise<CommitResult>
  readChanges: (windowId: string, handleId: string, cursor: string, options?: ReadChangesOptions) => Promise<ChangesResult>
  limits: (windowId: string, handleId: string) => Promise<LimitsResult>
}

export interface RegisterStorageHandlersOptions<EO extends { raw?: unknown } = { raw?: unknown }> {
  context: EventContext<unknown, EO>
  control: StorageHandlerControl
  resolveSender: (handlerOptions: unknown) => StorageInvokeSender | undefined
}

/**
 * `options.raw.ipcMainEvent.sender` is the Electron sender; tests and other
 * transports may omit it. An unattributable invoke is refused, never guessed.
 */
export function resolveStorageIpcSender(handlerOptions: unknown): {
  id: number
  isDestroyed: () => boolean
} | undefined {
  const patched = handlerOptions as { raw?: { ipcMainEvent?: { sender?: { id: number, isDestroyed: () => boolean } } } } | undefined
  return patched?.raw?.ipcMainEvent?.sender
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function handleIdOf(request: unknown): string | undefined {
  if (!isRecord(request) || typeof request.handleId !== 'string' || request.handleId.length === 0)
    return undefined
  return request.handleId
}

export function registerStorageHandlers<EO extends { raw?: unknown }>(options: RegisterStorageHandlersOptions<EO>): void {
  const { context, control, resolveSender } = options
  const denied = { outcome: 'denied' as const }
  const invalid = { outcome: 'invalid-request' as const }

  defineInvokeHandler(context, electronStorageAcquireHandle, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    if (!isRecord(request) || typeof request.namespaceId !== 'string' || request.namespaceId.length === 0)
      return invalid
    return control.acquireHandle(sender.windowId, request.namespaceId)
  })

  defineInvokeHandler(context, electronStorageReleaseHandle, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId)
      return invalid
    return control.releaseHandle(sender.windowId, handleId)
  })

  defineInvokeHandler(context, electronStorageRead, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId || typeof (request as { key?: unknown }).key !== 'string')
      return invalid
    return control.read(sender.windowId, handleId, (request as { key: string }).key)
  })

  defineInvokeHandler(context, electronStorageList, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId)
      return invalid
    return control.list(sender.windowId, handleId)
  })

  defineInvokeHandler(context, electronStorageSnapshot, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId)
      return invalid
    return control.snapshot(sender.windowId, handleId)
  })

  defineInvokeHandler(context, electronStorageCommit, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId || !isRecord((request as { changeSet?: unknown }).changeSet))
      return invalid
    return control.commit(sender.windowId, handleId, (request as { changeSet: ChangeSet }).changeSet)
  })

  defineInvokeHandler(context, electronStorageClear, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId)
      return invalid
    return control.clear(sender.windowId, handleId)
  })

  defineInvokeHandler(context, electronStorageReadChanges, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    const cursor = isRecord(request)
      ? request.cursor
      : undefined
    const readOptions = isRecord(request)
      ? request.options
      : undefined
    if (!handleId || typeof cursor !== 'string')
      return invalid
    if (readOptions !== undefined && (!isRecord(readOptions) || (readOptions.limit !== undefined && typeof readOptions.limit !== 'number')))
      return invalid
    return control.readChanges(sender.windowId, handleId, cursor, readOptions as ReadChangesOptions | undefined)
  })

  defineInvokeHandler(context, electronStorageLimits, async (request, handlerOptions) => {
    const sender = resolveSender(handlerOptions)
    if (!sender)
      return denied
    const handleId = handleIdOf(request)
    if (!handleId)
      return invalid
    return control.limits(sender.windowId, handleId)
  })
}
