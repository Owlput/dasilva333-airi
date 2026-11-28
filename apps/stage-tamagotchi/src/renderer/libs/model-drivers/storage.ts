/**
 * The app's storage primitives, and the host's own stores layered on them (§4.6, D17).
 *
 * Main has no web storage (§1.7), so every persisted host fact — model records, profiles, the prompt store,
 * migration markers — lives here, in a renderer, addressed under `local:model-drivers.…` in the app's existing
 * `airi-local` unstorage namespace. That is the key space `docs/data-catalog.md` documents, so the catalog and
 * the code agree by construction rather than by discipline.
 *
 * This module supplies two things and nothing else:
 *
 *   - **the primitives.** `createUnstoragePort` turns the app's unstorage instance into a `WindowStorage` — get,
 *     set, remove, a prefix scan — and knows nothing about drivers. Any subsystem in this window can take the
 *     same object;
 *   - **the host's own stores.** Records and prompts are host records with their own key prefixes, so they are
 *     composed here from the same primitives and handed to the adapter as a prompt sink.
 *
 * **Driver namespaces are not composed here.** The adapter composes them from these primitives, one per driver,
 * so there is one place that knows the layout and one hub that fans out a window's writes
 * (`adapter.storageFor(driverId)` is the same namespace a driver sees as `HostServices.storage`).
 */
import type { WindowStorage } from '@proj-airi/stage-renderer-sdk'
import type { HostRecordStores, PromptStore } from '@proj-airi/stage-renderer-sdk/host'

import {
  createHostRecordStores,
  createPromptStore,
} from '@proj-airi/stage-renderer-sdk/host'

/**
 * The app's unstorage namespace for device-local values. Keys under it are `local:…`.
 *
 * The backend is passed in rather than imported here, so this module stays free of the app's database (and of
 * IndexedDB, which a test or an in-process host does not have). `bootstrapModelDriverAdapter` supplies the real
 * one; a test supplies a map.
 */
const LOCAL_NAMESPACE = 'local:'

/**
 * The `base` option the `local` mount's IndexedDB driver was created with
 * (`indexedDbDriver({ base: 'airi-local' })` in `@proj-airi/stage-ui/database/storage`).
 *
 * Only `keys()` needs it — see `fromBackendKey`.
 */
const LOCAL_DRIVER_BASE = 'airi-local'

/** The subset of `unstorage`'s surface the primitive needs, so a test can pass a plain object. */
export interface UnstorageLike {
  getItem: <T = unknown>(key: string) => Promise<T | null>
  setItem: (key: string, value: unknown) => Promise<void>
  removeItem: (key: string) => Promise<void>
  getKeys: (base?: string) => Promise<string[]>
}

export interface UnstoragePortOptions {
  /** The mount this port reads. Defaults to the app's `local:` namespace. */
  namespace?: string
  /**
   * The `base` the mount's IndexedDB driver was created with, when it has one. Defaults to `airi-local`,
   * the base of the `local` mount.
   */
  driverBase?: string
}

/**
 * Wrap a `unstorage` instance as a window storage primitive, namespaced.
 *
 * `keys(prefix)` returns **full** keys (with the namespace prefix stripped but the prefix argument included),
 * because the host's backup reads them back with `get`: a key that cannot be re-read is not a key.
 *
 * **Why `keys()` scans the namespace and filters here instead of passing the prefix to unstorage.** Two layers of
 * `unstorage` disagree with the contract a mounted driver is expected to honour:
 *
 *   1. `unstorage/drivers/indexedb`'s `getKeys()` ignores its `base` argument and returns raw `idb-keyval` keys,
 *      which already carry the driver base (`airi-local:…`). Single-key `getItem`/`setItem` compose that base
 *      correctly, so reads and writes agree — only the scan does not;
 *   2. `unstorage` then builds each result as `<mountpoint><normalizeKey(driverKey)>`, i.e. `local:` +
 *      `airi-local:…` with every `/` turned into `:`.
 *
 * So the key that comes back is `local:airi-local:model-drivers.models.model_a`, and `getKeys('local:model-drivers.')`
 * filters on that composed string — matching nothing. Every prefix scan through this port returned an empty array,
 * which is how a driver with imported models reported zero rows to the manager. `normalizeStorageKey` in
 * `stores/sync-engine.ts` undoes the same shape for the same reason.
 *
 * The model-driver key spaces are dotted (P3-D24), so their keys survive this layer byte-identical; the `:` → `/`
 * restoration below is what keeps another subsystem's slash-separated key (`chat/sessions/{id}`) readable through
 * the same port.
 *
 * The verification for this is a suite asserting both shapes: `storage.test.ts` feeds a backend that reproduces
 * `indexedb`'s behaviour and a plain one, and both must yield the same host keys.
 */
export function createUnstoragePort(backend: UnstorageLike, options: UnstoragePortOptions = {}): WindowStorage {
  const { namespace = LOCAL_NAMESPACE, driverBase = LOCAL_DRIVER_BASE } = options
  const toBackendKey = (key: string) => `${namespace}${key}`

  /**
   * One key `getKeys` returned → the host key it names: namespace stripped, the driver's own base stripped, and
   * unstorage's `:` separators restored to the `/` the port (and every caller) names keys with.
   *
   * Tolerant by construction: a backend that honours the prefix contract returns `local:model/x` (or even
   * `model/x` from a double), and both fall through unchanged.
   */
  const fromBackendKey = (key: string) => {
    let rest = key.startsWith(namespace) ? key.slice(namespace.length) : key
    if (driverBase && rest.startsWith(`${driverBase}:`))
      rest = rest.slice(driverBase.length + 1)
    return rest.replace(/:/g, '/')
  }

  return {
    async get<T>(key: string) {
      const value = await backend.getItem<T>(toBackendKey(key))
      // `unstorage` says `null` for "absent"; the port says `undefined`, because a stored `null` is a value.
      return value === null ? undefined : value
    },

    async set<T>(key: string, value: T) {
      await backend.setItem(toBackendKey(key), value)
    },

    async remove(key: string) {
      await backend.removeItem(toBackendKey(key))
    },

    async keys(prefix = '') {
      // Ask for the namespace only: that is the one base `indexedb`'s `getKeys()` cannot break, because the
      // mountpoint is the part `unstorage` composes itself. The prefix is applied to the restored keys below.
      const keys = await backend.getKeys(namespace)
      return keys.map(fromBackendKey).filter(key => key.startsWith(prefix))
    },
  }
}

export interface RendererHostStorage {
  /** The window's primitives: what the adapter composes a driver namespace from. */
  port: WindowStorage
  records: HostRecordStores
  prompts: PromptStore
}

/**
 * The renderer's host storage.
 *
 * One instance per window: the records are shared through IndexedDB, so a second window reading the catalogue
 * and this one are reading the same keys — which is what makes a cross-window view of the same host records
 * correct without a sync.
 */
export function createRendererHostStorage(backend: UnstorageLike): RendererHostStorage {
  const port = createUnstoragePort(backend)

  return {
    port,
    records: createHostRecordStores(port),
    prompts: createPromptStore(port),
  }
}
