import type { StorageBackend } from '@proj-airi/storage-sdk'

import type { StorageNamespaceOffer } from './registry'

import { createContext } from '@moeru/eventa/adapters/electron/main'
import { createFilesystemBackend } from '@proj-airi/storage-adapter-filesystem'
import { createStorageHost } from '@proj-airi/storage-sdk'
import { BrowserWindow, ipcMain, webContents } from 'electron'

import { electronStorageHandleChanged } from '../../../shared/storage-eventa'
import { registerStorageHandlers, resolveStorageIpcSender } from './handlers'
import { createStorageHandleRegistry } from './registry'

type MainEventContext = ReturnType<typeof createContext>['context']

export interface DesktopStorageServiceOptions {
  /** The global main-process eventa context. */
  context: MainEventContext
  /** Main-owned filesystem directory for the namespaces offered here. */
  directory: string
  /** Main's allowlist. Renderer can acquire a handle only for an offer. */
  offers?: readonly StorageNamespaceOffer[]
}

export interface DesktopStorageService {
  shutdown: () => Promise<void>
}

/** Same derivation as the model-driver host: a reload keeps the webContents identity. */
export function storageWindowId(webContentsId: number): string {
  return `w${webContentsId}`
}

function windowFor(windowId: string): BrowserWindow | undefined {
  const id = Number(windowId.slice(1))
  const contents = Number.isSafeInteger(id)
    ? webContents.fromId(id)
    : undefined
  const window = contents
    ? BrowserWindow.fromWebContents(contents)
    : null
  return window && !window.isDestroyed()
    ? window
    : undefined
}

/**
 * Main owns the filesystem host. Renderer never receives a StorageHandle:
 * it receives an opaque handle id and every invoke is checked against the
 * sending window before the registry calls the in-process handle.
 */
export async function createDesktopStorageService(options: DesktopStorageServiceOptions): Promise<DesktopStorageService> {
  const backend: StorageBackend = createFilesystemBackend({ directory: options.directory })
  const host = createStorageHost({
    backends: { filesystem: backend },
  })
  const trackedWindows = new Set<string>()

  const registry = createStorageHandleRegistry({
    host,
    backend: 'filesystem',
    offers: options.offers ?? [],
    notify: (windowId, handleId) => {
      const window = windowFor(windowId)
      if (!window)
        return
      const { context, dispose } = createContext(ipcMain, window)
      try {
        context.emit(electronStorageHandleChanged, { handleId })
      }
      finally {
        dispose()
      }
    },
  })

  const trackWindow = (windowId: string, webContentsId: number): void => {
    if (trackedWindows.has(windowId))
      return
    const contents = webContents.fromId(webContentsId)
    if (!contents)
      return
    trackedWindows.add(windowId)
    contents.once('destroyed', () => {
      trackedWindows.delete(windowId)
      registry.dropWindow(windowId)
    })
  }

  registerStorageHandlers({
    context: options.context,
    control: registry,
    resolveSender: (handlerOptions) => {
      const sender = resolveStorageIpcSender(handlerOptions)
      if (!sender || sender.isDestroyed())
        return undefined
      const windowId = storageWindowId(sender.id)
      trackWindow(windowId, sender.id)
      return { windowId, tag: sender.id }
    },
  })

  await registry.openNamespaces()

  let closed = false
  return {
    async shutdown() {
      if (closed)
        return
      closed = true
      trackedWindows.clear()
      registry.close()
      await backend.close?.()
    },
  }
}
