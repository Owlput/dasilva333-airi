import type { Pinia } from 'pinia'

declare global {
  interface Window {
    airi?: Record<string, unknown>
  }
}

/** Resolves one store; runs the first time the console reads the handle, not at registration. */
export type DebugStoreAccessor = (pinia: Pinia) => unknown

/**
 * Publishes the app's stores on `window.airi` for live debugging.
 *
 * NOTICE: every entry is a getter, so listing a store here is never the reason
 * it is constructed. Store setups are not free — the card store reads IndexedDB,
 * the display-model store scans its catalog, the providers store probes WebGPU —
 * and a debug handle that instantiated them made `/settings` pay for work only
 * the stage uses. Accessors are handed the app's pinia rather than relying on
 * `activePinia`, because this runs from the entry before any component exists.
 *
 * The bridge is merged into, not replaced: the chat session store publishes its
 * own handle (`window.airi.chat`) from its setup, so a write here must survive it.
 */
export function publishDebugBridge(pinia: Pinia, stores: Record<string, DebugStoreAccessor>): void {
  if (typeof window === 'undefined')
    return

  const bridge = (window.airi ??= {})

  for (const [name, resolve] of Object.entries(stores)) {
    Object.defineProperty(bridge, name, {
      configurable: true,
      enumerable: true,
      get: () => resolve(pinia),
    })
  }
}
