import type { InvokeEventa, InvokeFunction } from '@moeru/eventa'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
// NOTICE: vue's deep `ref()` unwrapping rewrites nested function/property shapes and
// breaks the exact EventContext type (TS2345 on extensions); the context object must
// stay non-reactive inside the wrapper, so hold it in a shallowRef.
import { shallowRef } from 'vue'

type EventaContext = ReturnType<typeof createContext>['context']
type IpcRendererLike = Parameters<typeof createContext>[0]

let sharedContext: EventaContext | undefined

function resolveIpcRenderer(ipcRenderer?: IpcRendererLike): IpcRendererLike | undefined {
  if (ipcRenderer) {
    return ipcRenderer
  }

  return (globalThis as { window?: { electron?: { ipcRenderer?: IpcRendererLike } } }).window?.electron?.ipcRenderer
}

export function getElectronEventaContext(ipcRenderer?: IpcRendererLike): EventaContext | undefined {
  const resolved = resolveIpcRenderer(ipcRenderer)
  if (!resolved) {
    return undefined
  }

  sharedContext ??= createContext(resolved).context
  return sharedContext
}

export function useElectronEventaContext(ipcRenderer?: IpcRendererLike) {
  return shallowRef(getElectronEventaContext(ipcRenderer))
}

export function useElectronEventaInvoke<Res, Req = undefined, ResErr = Error, ReqErr = Error>(invoke: InvokeEventa<Res, Req, ResErr, ReqErr>, context?: EventaContext): InvokeFunction<Res, Req, EventaContext> {
  const ctx = context ?? getElectronEventaContext()

  if (!ctx) {
    const unavailableInvoke: InvokeFunction<Res, Req, EventaContext> = async () => {
      console.warn('Electron IPC is not available in this environment. This invoke will do nothing.')
      throw new Error('Electron IPC not available')
    }
    return unavailableInvoke
  }

  return defineInvoke(ctx, invoke)
}

export function resetElectronEventaContextForTesting() {
  sharedContext = undefined
}
