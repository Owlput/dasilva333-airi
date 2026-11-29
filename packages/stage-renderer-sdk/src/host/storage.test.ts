/**
 * One driver's storage namespace: isolation, `keys()`, `watch` and concurrent writes (§4.6, §9.1).
 *
 * Isolation is structural rather than a rule a driver is trusted to follow — the adapter composes the prefix, so
 * a driver never sees a full key and cannot name another driver's. These cases assert that from both ends: the
 * driver's view, and what actually landed in the window's primitives.
 */
import type { WindowStorage } from './storage'

import { describe, expect, it } from 'vitest'

import { createDriverStorage, createDriverStorageHub, driverStoragePrefix, driverStorageRoot } from './storage'

const ALPHA = 'ai.moeru.airi.test.storage.alpha'
const BETA = 'ai.moeru.airi.test.storage.beta'

function createRecorder() {
  const map = new Map<string, unknown>()
  const port: WindowStorage = {
    async get<T>(key: string) {
      return map.get(key) as T | undefined
    },
    async set(key, value) {
      map.set(key, value)
    },
    async getBytes(key) {
      const value = map.get(key)
      return value instanceof Uint8Array ? value : undefined
    },
    async setBytes(key, bytes) {
      map.set(key, bytes)
    },
    async remove(key) {
      map.delete(key)
    },
    async keys(prefix = '') {
      return [...map.keys()].filter(key => key.startsWith(prefix)).sort()
    },
  }
  return { map, port }
}

describe('driver storage namespaces', () => {
  it('isolates two drivers that use the same relative key', async () => {
    const { port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })
    const beta = createDriverStorage({ store: port, driverId: BETA })

    await alpha.set('settings', { scale: 1.2 })
    await beta.set('settings', { scale: 0.8 })

    expect(await alpha.get('settings')).toEqual({ scale: 1.2 })
    expect(await beta.get('settings')).toEqual({ scale: 0.8 })
  })

  it('scopes keys() to the driver, and strips the prefix from what it returns', async () => {
    const { map, port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })
    const beta = createDriverStorage({ store: port, driverId: BETA })

    await alpha.set('a.one', 1)
    await alpha.set('a.two', 2)
    await beta.set('b.one', 3)

    expect(await alpha.keys()).toEqual(['a.one', 'a.two'])
    expect(await beta.keys()).toEqual(['b.one'])

    // What the primitives hold is the composed path, which is the proof that the driver never named it.
    expect([...map.keys()].sort()).toEqual([
      `${driverStoragePrefix(ALPHA)}a.one`,
      `${driverStoragePrefix(ALPHA)}a.two`,
      `${driverStoragePrefix(BETA)}b.one`,
    ])
  })

  it('joins the root and the key with exactly one separator, so no namespace is empty', async () => {
    const { map, port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })

    await alpha.set('settings', true)

    expect(driverStorageRoot(ALPHA)).toBe(`airi-driver.${ALPHA}`)
    expect(driverStoragePrefix(ALPHA)).toBe(`airi-driver.${ALPHA}.`)
    // Nothing leading, trailing or doubled: the rule is `.` between namespaces, and an empty namespace is not one.
    expect([...map.keys()]).toEqual([`airi-driver.${ALPHA}.settings`])
    for (const key of map.keys()) {
      expect(key).not.toContain('/')
      expect(key.split('.')).not.toContain('')
    }
  })

  it('normalises a leading separator so a driver cannot escape its namespace by accident', async () => {
    const { map, port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })

    await alpha.set('/settings', true)
    await alpha.set('.volume', 0.5)

    expect(await alpha.get('settings')).toBe(true)
    expect(await alpha.get('volume')).toBe(0.5)
    expect([...map.keys()].sort()).toEqual([
      `${driverStoragePrefix(ALPHA)}settings`,
      `${driverStoragePrefix(ALPHA)}volume`,
    ])
  })

  it('fans a write out to every handle in the same window, and not to another driver', async () => {
    const { port } = createRecorder()
    const hub = createDriverStorageHub()
    const first = createDriverStorage({ store: port, driverId: ALPHA, hub })
    const second = createDriverStorage({ store: port, driverId: ALPHA, hub })
    const other = createDriverStorage({ store: port, driverId: BETA, hub })

    const seen: Array<unknown> = []
    const seenOther: Array<unknown> = []
    first.watch('theme', value => seen.push(value))
    second.watch('theme', value => seen.push(value))
    other.watch('theme', value => seenOther.push(value))

    await first.set('theme', 'dark')
    await first.remove('theme')

    // A panel and a mount in one window see each other's writes — each of them twice, once per write — and a
    // second driver's namespace hears nothing.
    expect(seen).toEqual(['dark', 'dark', undefined, undefined])
    expect(seenOther).toEqual([])
  })

  it('is last-write-wins for concurrent writes, which is the documented driver responsibility', async () => {
    const { port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })

    await Promise.all([
      alpha.set('counter', 1),
      alpha.set('counter', 2),
      alpha.set('counter', 3),
    ])

    expect(await alpha.get('counter')).toBe(3)
  })

  it('is a no-op watch when the window has no hub', async () => {
    const { port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })

    const unsubscribe = alpha.watch('settings', () => {
      throw new Error('a watch without a hub must not fire')
    })
    await alpha.set('settings', {})
    unsubscribe()
    expect(await alpha.get('settings')).toEqual({})
  })

  it('resolves a write only once the backend has it, and lets this window see it at once', async () => {
    const { map, port } = createRecorder()
    const hub = createDriverStorageHub()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA, hub })
    const seen: unknown[] = []
    alpha.watch('settings', value => seen.push(value))

    const written = alpha.set('settings', { scale: 1.5 })

    // The watcher is told now; the promise is the durability boundary, and both are the contract.
    expect(seen).toEqual([{ scale: 1.5 }])
    await written
    expect(map.get(`${driverStoragePrefix(ALPHA)}settings`)).toEqual({ scale: 1.5 })
    expect(await alpha.get('settings')).toEqual({ scale: 1.5 })
  })

  it('carries bytes as bytes, unprefixed and unencoded, and lists the key like any other', async () => {
    const { map, port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })

    const bytes = new Uint8Array([80, 75, 3, 4, 0, 255])
    await alpha.setBytes('model.a.bytes', bytes)

    // What landed is the array itself, not a base64 string and not a numeric-keyed object — the failure mode a JSON
    // port produces silently. `Array.from` because a `Uint8Array` from the recorder is a different reference.
    expect(Array.from(map.get(`${driverStoragePrefix(ALPHA)}model.a.bytes`) as Uint8Array)).toEqual([80, 75, 3, 4, 0, 255])
    expect(Array.from((await alpha.getBytes('model.a.bytes')) as Uint8Array)).toEqual([80, 75, 3, 4, 0, 255])
    expect(await alpha.keys()).toEqual(['model.a.bytes'])
  })

  it('answers "no bytes" for a key that holds a serialized value', async () => {
    const { port } = createRecorder()
    const alpha = createDriverStorage({ store: port, driverId: ALPHA })

    await alpha.set('settings', { scale: 1 })
    await alpha.setBytes('model.a.bytes', new Uint8Array([1, 2, 3]))

    // Two questions, not two formats of one answer. A driver that changed its own encoding reads with `getBytes`
    // first and gets `undefined` for the archive it wrote before the change, which is what lets it fall back to its
    // old decoder instead of being handed a string it would have to sniff. `get` is not that decoder either: it
    // answers with the value as stored, whatever it is.
    expect(await alpha.getBytes('settings')).toBeUndefined()
    expect(await alpha.get('settings')).toEqual({ scale: 1 })
    expect(Array.from((await alpha.get('model.a.bytes')) as unknown as Uint8Array)).toEqual([1, 2, 3])
  })
})
