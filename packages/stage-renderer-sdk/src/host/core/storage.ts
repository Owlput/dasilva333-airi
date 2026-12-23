/**
 * The in-memory storage backend for the tests and the harness. It clones on read, so a caller cannot
 * mutate what is persisted without a `set`.
 */
import type { WindowStorage } from '../storage'

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function')
    return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

/** An in-memory port: the test backend, and the fallback for a host with no persistence. */
export function createMemoryStoragePort(initial: Record<string, unknown> = {}): WindowStorage {
  const map = new Map<string, unknown>(Object.entries(initial))

  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      if (!map.has(key))
        return undefined
      return cloneValue(map.get(key) as T)
    },
    async set(key: string, value: unknown): Promise<void> {
      map.set(key, cloneValue(value))
    },
    async getBytes(key: string): Promise<Uint8Array | undefined> {
      const value = map.get(key)
      // Copied for the same reason `get` clones: a caller must not mutate stored bytes.
      return value instanceof Uint8Array
        ? new Uint8Array(value)
        : undefined
    },
    async setBytes(key: string, bytes: Uint8Array): Promise<void> {
      map.set(key, new Uint8Array(bytes))
    },
    async remove(key: string): Promise<void> {
      map.delete(key)
    },
    async keys(prefix = ''): Promise<string[]> {
      return [
        ...map.keys(),
      ].filter(key => key.startsWith(prefix)).sort()
    },
  }
}
