/**
 * The web window's storage primitives and the host stores layered on them (redesign v27).
 *
 * A per-app twin of `apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.ts`, the same way
 * `dev-host.ts` was a twin: cross-app imports are not a thing, and this is the file the production
 * web host feeds to `createModelDriverAdapter` / `createModelDriverHostService`. Both halves are
 * browser-safe by construction — the backend is injected, so the module itself never touches Electron.
 *
 * The behavior of `keys()` is load-bearing, not incidental: `unstorage/drivers/indexedb` answers
 * `getKeys()` ignoring its `base` and returns keys already carrying the driver base, and unstorage
 * then composes `<mountpoint><normalizeKey(key)>` on top. The canonical file documents the whole
 * shape with its fix, and `apps/stage-tamagotchi/src/renderer/libs/model-drivers/storage.test.ts`
 * pins both backends (the lying `indexedb` one and an honest one) against the same expectations —
 * if this twin drifts, that suite's scenarios are the regression spec to port.
 */
import type { WindowStorage } from '@proj-airi/stage-renderer-sdk'
import type { HostRecordStores, PromptStore } from '@proj-airi/stage-renderer-sdk/host'

import { createHostRecordStores, createPromptStore } from '@proj-airi/stage-renderer-sdk/host'

/** The app's unstorage namespace for device-local values (`docs/data-catalog.md`). */
const LOCAL_NAMESPACE = 'local:'

/** The `base` of the `local` mount's IndexedDB driver (`stage-ui/database/storage.ts`). */
const LOCAL_DRIVER_BASE = 'airi-local'

/** The subset of `unstorage`'s surface the port needs (identical to the desktop twin). */
export interface UnstorageLike {
  getItem: <T = unknown>(key: string) => Promise<T | null>
  setItem: (key: string, value: unknown) => Promise<void>
  getItemRaw: <T = unknown>(key: string) => Promise<T | null>
  setItemRaw: (key: string, value: unknown) => Promise<void>
  removeItem: (key: string) => Promise<void>
  getKeys: (base?: string) => Promise<string[]>
}

/**
 * Wrap the app's unstorage instance as a namespaced `WindowStorage`.
 * See the module header: `keys` repairs the indexeddb double-prefix, bytes go through the raw pair
 * so a model archive stays a `Uint8Array` in IndexedDB instead of a 33%-larger base64 string.
 */
export function createUnstoragePort(backend: UnstorageLike): WindowStorage {
  const toBackendKey = (key: string) => `${LOCAL_NAMESPACE}${key}`
  const fromBackendKey = (key: string) => {
    let rest = key.startsWith(LOCAL_NAMESPACE)
      ? key.slice(LOCAL_NAMESPACE.length)
      : key
    if (rest.startsWith(`${LOCAL_DRIVER_BASE}:`))
      rest = rest.slice(LOCAL_DRIVER_BASE.length + 1)
    return rest.replace(/:/g, '/')
  }

  return {
    async get<T>(key: string) {
      const value = await backend.getItem<T>(toBackendKey(key))
      // `unstorage` says `null` for "absent"; the port says `undefined`, because a stored `null` is a value.
      return value === null
        ? undefined
        : value
    },
    async set<T>(key: string, value: T) {
      await backend.setItem(toBackendKey(key), value)
    },
    async getBytes(key: string) {
      const value = await backend.getItemRaw<unknown>(toBackendKey(key))
      // A key written as a base64 string is not bytes; `undefined` lets the driver decode its own old writes.
      return value instanceof Uint8Array
        ? value
        : undefined
    },
    async setBytes(key: string, bytes: Uint8Array) {
      await backend.setItemRaw(toBackendKey(key), bytes)
    },
    async remove(key: string) {
      await backend.removeItem(toBackendKey(key))
    },
    async keys(prefix = '') {
      // Ask for the namespace only — the mountpoint is the part unstorage composes itself, so it is the one
      // base `indexedb`'s getKeys cannot break. The prefix filters on the restored keys below.
      const keys = await backend.getKeys(LOCAL_NAMESPACE)
      return keys.map(fromBackendKey).filter(key => key.startsWith(prefix))
    },
  }
}

export interface RendererHostStorage {
  port: WindowStorage
  records: HostRecordStores
  prompts: PromptStore
}

/** The window's host storage; one instance per window, records shared through IndexedDB. */
export function createRendererHostStorage(backend: UnstorageLike): RendererHostStorage {
  const port = createUnstoragePort(backend)
  return {
    port,
    records: createHostRecordStores(port),
    prompts: createPromptStore(port),
  }
}
