import type { IpcRenderer } from '@electron-toolkit/preload'

/**
 * Safely retrieves the Electron IPC renderer if available.
 * Returns a no-op mock in browser-only environments to prevent crashes.
 */
export function getIpcRenderer(): IpcRenderer {
  if (typeof window !== 'undefined' && window.electron?.ipcRenderer) {
    return window.electron.ipcRenderer
  }

  // No-op mock for browser environments
  const noop = () => {}
  const noopPromise = async () => {}
  const noopListeners = () => () => {}

  const mock: IpcRenderer = {
    send: noop,
    sendSync: noop,
    sendTo: noop,
    sendToHost: noop,
    postMessage: noop,
    invoke: noopPromise,
    on: noopListeners,
    once: noopListeners,
    removeListener: () => mock,
    removeAllListeners: noop,
  }
  return mock
}

/**
 * Safely retrieves the platform name.
 * Returns 'web' in browser-only environments.
 */
export function getPlatform(): string {
  if (typeof window !== 'undefined' && window.platform) {
    return window.platform
  }

  return 'web'
}
