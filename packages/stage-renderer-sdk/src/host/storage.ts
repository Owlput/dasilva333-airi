/**
 * The storage layers, from a window's primitives down to one driver's namespace.
 *
 * Three layers, and each one only knows the one below it:
 *
 *   1. **the application's primitives** — `WindowStorage`: get, set, a byte pair, remove, a prefix scan. It knows nothing
 *      about drivers, records or layout, which is what lets any other subsystem in the same window reuse it;
 *   2. **the adapter** — `createDriverStorage`: binds one primitives object to one driver id, adds the prefix
 *      on the way in, strips it on the way out, scopes `keys()`, and routes `watch` through a per-window hub.
 *      This is where isolation lives;
 *   3. **the driver** — `HostStorageInterface`: relative keys inside its own namespace, no idea where it is.
 *
 * Isolation is therefore structural rather than a rule a driver is trusted to follow: a driver cannot name
 * another driver's key, because it never sees a composed path. The host core's own records and prompt store do
 * not go through layer 2 — they address the primitives directly with their own prefixes, which is why this file
 * exports both the primitive and the one function that narrows it.
 */
import type { HostStorageInterface, ModelPromptPublication } from '../contract/host-services'
import type { ContractResult, ModelDriverId } from '../contract/shared'

/**
 * A window's storage primitives.
 *
 * Deliberately unaware of drivers, records and layout: the same object can back a driver's namespace, the host's
 * record stores, a panel's scratch data or anything else that lives in one window. `keys(prefix)` is a prefix
 * scan, not a glob — that is all a namespace facade, a backup or an enumeration needs.
 *
 * Values are opaque and structured-cloneable. An implementation that hands out references would let a caller
 * mutate a stored value without a `set`; a real backend clones implicitly, and a test backend must do so
 * explicitly to be honest about it.
 */
export interface WindowStorage {
  get: <T = unknown>(key: string) => Promise<T | undefined>
  set: (key: string, value: unknown) => Promise<void>
  /**
   * Read one value as raw bytes.
   *
   * A separate pair from `get`/`set` because the two answer different questions at the backend: `set` serializes a
   * value (the real one is `unstorage`, which stores JSON), while a renderer's archive goes to disk as bytes. The
   * app's port implements this with the backend's own raw primitives, which for IndexedDB means the array is stored
   * natively — no base64, no second copy (`createUnstoragePort` in `apps/stage-tamagotchi`).
   *
   * `undefined` means the key holds no bytes; a key holding a serialized value is that case, not an error.
   */
  getBytes: (key: string) => Promise<Uint8Array | undefined>
  /** Write one value as raw bytes, bypassing serialization entirely. */
  setBytes: (key: string, bytes: Uint8Array) => Promise<void>
  remove: (key: string) => Promise<void>
  keys: (prefix?: string) => Promise<string[]>
}

/**
 * Where a published prompt goes.
 *
 * The adapter does not store prompts: the store's rules (strictly newer wins, an empty pair is a value, a
 * superseded publication is replaced rather than archived — P1-D26) belong with the records the host owns, and the embedder builds that store from the same
 * primitives. The adapter only reports a refusal.
 */
export interface PromptSink {
  publish: (publication: ModelPromptPublication) => Promise<ContractResult<unknown>>
}

/**
 * In-process fan-out for one driver's storage writes.
 *
 * Deliberately per driver rather than per window: a driver gets one handle per mount, panel, picker and provider
 * instance, all addressing the same namespace, so a write through one handle has to reach the others in this window.
 *
 * This is the *record* half of the driver's storage. A write reaches a different window through `sharedValue`
 * (`host/shared-value.ts`), not through here: a storage write is durable and made when the driver decides to make it,
 * while a value under a moving control is a live value and is a different port (P3-D28).
 */
export interface DriverStorageHub {
  subscribe: (driverId: string, key: string, handler: (value: unknown) => void) => () => void
  publish: (driverId: string, key: string, value: unknown) => void
}

export function createDriverStorageHub(): DriverStorageHub {
  const handlers = new Map<string, Set<(value: unknown) => void>>()
  const id = (driverId: string, key: string) => `${driverId}\u0000${key}`

  /** This window's watchers for one key. Never throws: one buggy watcher must not make storage unwritable. */
  function publish(driverId: string, key: string, value: unknown): void {
    const bucket = handlers.get(id(driverId, key))
    if (!bucket)
      return
    for (const handler of [...bucket]) {
      try {
        handler(value)
      }
      catch {
        // A watcher that throws must not break the write that triggered it.
      }
    }
  }

  return {
    subscribe(driverId, key, handler) {
      const slot = id(driverId, key)
      const bucket = handlers.get(slot) ?? new Set()
      bucket.add(handler)
      handlers.set(slot, bucket)
      return () => {
        bucket.delete(handler)
        if (bucket.size === 0)
          handlers.delete(slot)
      }
    },
    publish,
  }
}

/**
 * The prefix one driver's namespace is rooted at — `airi-driver.{driverId}`, with no trailing separator.
 *
 * A driver never learns it: it is a physical location, and the facade below joins and strips it.
 *
 * **The naming rule** (P3-D24): a key is a sequence of namespaces separated by `.`; each namespace is letters,
 * digits, `_` and `-`. No `/`, and no empty namespace (so no leading, trailing or doubled `.`). Two separate
 * reasons, and both are load-bearing:
 *
 *   - **`/` is rewritten.** The window's storage is `unstorage` over IndexedDB, and `unstorage` normalizes every
 *     `/` (and `\`) in a key to `:`, so a slash-separated key comes back as a different string than the one that
 *     went in.
 *   - **`.` is not.** A dotted key round-trips verbatim, and the layout is legible in devtools as written.
 *
 * The driver id is itself a dotted namespace (`ai.moeru.airi.live2d`), so it contributes its segments rather than
 * one opaque segment. That is why a scan asks for `root + '.'` and never for `root` alone: the separator is what
 * proves the next segment belongs to a driver key and not to a longer id. Two ids where one is a dotted prefix of
 * the other would still be ambiguous, so the registry refuses to load that pair (`core/registry.ts`).
 */
export function driverStorageRoot(driverId: ModelDriverId): string {
  return `airi-driver.${driverId}`
}

/** The scan prefix for one driver: the root, terminated by the separator that starts every key under it. */
export function driverStoragePrefix(driverId: ModelDriverId): string {
  return `${driverStorageRoot(driverId)}.`
}

export interface DriverStorageOptions {
  /** The window's primitives. This is the only thing the facade needs, and it knows nothing about drivers. */
  store: WindowStorage
  driverId: ModelDriverId
  /** Cross-instance write feed for this window. Absent means `watch` is a no-op. */
  hub?: DriverStorageHub
}

/**
 * One driver's view of its own storage (§4.6): its keys, and only its keys.
 *
 * A key the driver passes is a relative dotted key; the root and the separator are added on the way in and stripped
 * on the way out, and `keys()` lists only what is below it.
 *
 * **A write is durable and immediate.** `set` hands the value to the backend and resolves when it is stored; this
 * window's watchers hear it at the same moment. There is no delay and no queue: a value that changes while a control
 * moves does not belong here, it goes through `sharedValue`, and the driver writes the record with a `set` once the
 * interaction is over (P3-D28). A control that called this per pointer move would be asking the backend to keep up
 * with the pointer, and the host would no longer be doing what it was told when it was told.
 */
export function createDriverStorage(options: DriverStorageOptions): HostStorageInterface {
  const { driverId, hub, store } = options
  const prefix = driverStoragePrefix(driverId)
  // A leading separator, `/` or `.`, would name the empty namespace the rule forbids; the facade drops it so a
  // driver cannot escape its own root by accident (a `..` segment is not expressible: it would need a separator).
  const absolute = (key: string) => `${prefix}${key.replace(/^[./]+/, '')}`
  const relative = (key: string) => key.slice(prefix.length)

  return {
    get<T>(key: string) {
      return store.get<T>(absolute(key))
    },
    set<T>(key: string, value: T) {
      // Watchers first, so a panel's own mount sees the value without waiting for the backend to answer — the same
      // split as the live port, one write behind.
      hub?.publish(driverId, key, value)
      return store.set(absolute(key), value)
    },
    getBytes(key: string) {
      return store.getBytes(absolute(key))
    },
    setBytes(key: string, bytes: Uint8Array) {
      // Published like any other write: a mount that watches its own archive key is unusual, but the rule is that a
      // write through this facade reaches this window's watchers, and a byte write is a write.
      hub?.publish(driverId, key, bytes)
      return store.setBytes(absolute(key), bytes)
    },
    remove(key: string) {
      hub?.publish(driverId, key, undefined)
      return store.remove(absolute(key))
    },
    async keys() {
      // `prefix`, not `root`: the separator is what proves a key belongs to this driver and not to a longer id.
      const keys = await store.keys(prefix)
      return keys.map(relative).filter(key => key.length > 0)
    },
    watch<T>(key: string, handler: (value: T | undefined) => void) {
      if (!hub)
        return () => {}
      return hub.subscribe(driverId, key, value => handler(value as T | undefined))
    },
  }
}
