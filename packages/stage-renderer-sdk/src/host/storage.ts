/**
 * The storage layers, from a window's primitives down to one driver's namespace.
 * `WindowStorage` knows nothing of drivers; `createDriverStorage` binds one driver's root and separators;
 * `HostStorageInterface` exposes relative keys, so a driver can never name another driver's key.
 */
import type { HostStorageInterface, ModelPromptPublication } from '../contract/host-services'
import type { ContractResult, ModelDriverId } from '../contract/shared'

/** A window's storage primitives; values are opaque and structured-cloneable. */
export interface WindowStorage {
  get: <T = unknown>(key: string) => Promise<T | undefined>
  set: (key: string, value: unknown) => Promise<void>
  /**
   * Read one value as raw bytes, bypassing `set`'s serialization; `undefined` when the key holds none.
   */
  getBytes: (key: string) => Promise<Uint8Array | undefined>
  /** Write one value as raw bytes, bypassing serialization entirely. */
  setBytes: (key: string, bytes: Uint8Array) => Promise<void>
  remove: (key: string) => Promise<void>
  keys: (prefix?: string) => Promise<string[]>
}

/** Where a published prompt goes; the embedder builds the store, the adapter only reports a refusal. */
export interface PromptSink {
  publish: (publication: ModelPromptPublication) => Promise<ContractResult<unknown>>
}

/** In-process fan-out for one driver's writes in one window; cross-window values are `sharedValue`. */
export interface DriverStorageHub {
  subscribe: (driverId: string, key: string, handler: (value: unknown) => void) => () => void
  publish: (driverId: string, key: string, value: unknown) => void
}

/** The window's storage watchers, keyed by driver and key. */
export function createDriverStorageHub(): DriverStorageHub {
  const handlers = new Map<string, Set<(value: unknown) => void>>()
  const id = (driverId: string, key: string) => `${driverId}\u0000${key}`

  /** Fan a write out to this window's watchers; one throwing watcher must not break it. */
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

/** One driver's root, `airi-driver.{driverId}`; keys are dotted because `unstorage` rewrites `/` to `:`. */
export function driverStorageRoot(driverId: ModelDriverId): string {
  return `airi-driver.${driverId}`
}

/** The scan prefix for one driver: the root, terminated by the separator that starts every key under it. */
export function driverStoragePrefix(driverId: ModelDriverId): string {
  return `${driverStorageRoot(driverId)}.`
}

/** What one driver's storage facade is built from. */
export interface DriverStorageOptions {
  /** The window's primitives; all the facade needs, and it knows nothing about drivers. */
  store: WindowStorage
  driverId: ModelDriverId
  /** Cross-instance write feed for this window. Absent means `watch` is a no-op. */
  hub?: DriverStorageHub
}

/**
 * One driver's view of its own storage: relative dotted keys, its keys only; `set` is durable and immediate.
 */
export function createDriverStorage(options: DriverStorageOptions): HostStorageInterface {
  const { driverId, hub, store } = options
  const prefix = driverStoragePrefix(driverId)
  // Drop a leading separator so a driver cannot name the empty namespace or escape its root.
  const absolute = (key: string) => `${prefix}${key.replace(/^[./]+/, '')}`
  const relative = (key: string) => key.slice(prefix.length)

  return {
    get<T>(key: string) {
      return store.get<T>(absolute(key))
    },
    set<T>(key: string, value: T) {
      // Watchers first, so a mount sees the value before the backend answers.
      hub?.publish(driverId, key, value)
      return store.set(absolute(key), value)
    },
    getBytes(key: string) {
      return store.getBytes(absolute(key))
    },
    setBytes(key: string, bytes: Uint8Array) {
      // A byte write is a write: it reaches this window's watchers too.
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
