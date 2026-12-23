/**
 * The window's storage primitives, against the two backends that actually exist.
 *
 * `createUnstoragePort` is the only place the host's storage contract meets a backend that does not honour it: the
 * app's `local:` mount is `indexedDbDriver({ base: 'airi-local' })`, whose `getKeys()` ignores its `base` argument
 * and returns raw `idb-keyval` keys, which `unstorage` then recomposes as `<mountpoint><colon-joined key>`. A
 * prefix scan through the port therefore used to come back **empty**, and a driver holding imported models
 * reported zero rows to the manager (`Manager pull: 0 row(s)`) while its writes and single-key reads were fine.
 *
 * So the first backend below reproduces that shape exactly — driver base on write, unhonoured base on scan,
 * `:` separators — and the second one honours the contract, as a plain map or an in-process host does. Every
 * assertion runs against both, because the port has to be right for either.
 */
import type { WindowStorage } from '@proj-airi/stage-renderer-sdk'

import type { UnstorageLike } from './storage'

import { createDriverStorage, driverStoragePrefix } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { createRendererHostStorage, createUnstoragePort } from './storage'

const NAMESPACE = 'local:'
const DRIVER_BASE = 'airi-local'
const DRIVER_ID = 'ai.moeru.airi.test.port' as const

/** `unstorage`'s `normalizeKey`, which is what it applies to a driver key before composing the returned one. */
function normalizeKey(key: string): string {
  return key.replace(/[/\\]/g, ':').replace(/:+/g, ':').replace(/^:|:$/g, '')
}

/**
 * The app's real stack: `local:` mount over `indexedDbDriver({ base: 'airi-local' })`.
 *
 * Written to be faithful to `unstorage/drivers/indexedb.mjs` and `unstorage/dist/index.mjs` rather than to be
 * convenient: `setItem`/`getItem` carry the driver base, and `getKeys` returns every stored key no matter what base
 * it was asked for, composed the way `unstorage` composes it and filtered by that base exactly as `unstorage` does.
 */
class IndexedDbShapedBackend implements UnstorageLike {
  readonly data = new Map<string, unknown>()

  private makeKey(key: string) {
    // `unstorage` strips the mountpoint before it hands a key to a mounted driver, and the driver then prepends
    // its own `base`. Reproduced, because the composed key unstorage returns is what breaks the scan.
    const relative = key.startsWith(NAMESPACE)
      ? key.slice(NAMESPACE.length)
      : key
    return `${DRIVER_BASE}:${relative}`
  }

  async getItem<T>(key: string): Promise<T | null> {
    return (this.data.get(this.makeKey(key)) as T | undefined) ?? null
  }

  async setItem(key: string, value: unknown): Promise<void> {
    this.data.set(this.makeKey(key), value)
  }

  /** `indexedb` implements both natively: same store, no serialization either way. */
  async getItemRaw<T>(key: string): Promise<T | null> {
    return this.getItem<T>(key)
  }

  async setItemRaw(key: string, value: unknown): Promise<void> {
    return this.setItem(key, value)
  }

  async removeItem(key: string): Promise<void> {
    this.data.delete(this.makeKey(key))
  }

  async getKeys(base = ''): Promise<string[]> {
    // `mountpoint + normalizeKey(driverKey)`, then `filterKeyByBase` — the whole of unstorage's `getKeys` for a
    // single mount whose driver ignores `base`.
    const normalizedBase = base
      ? `${normalizeKey(base)}:`
      : ''
    return [
      ...this.data.keys(),
    ]
      .map(key => `${NAMESPACE}${normalizeKey(key)}`)
      .filter(key => key.startsWith(normalizedBase))
  }
}

/** A backend that honours the prefix contract: a plain map, the way an in-process host or a test supplies one. */
class HonestBackend implements UnstorageLike {
  readonly data = new Map<string, unknown>()

  private makeKey(key: string) {
    return key.startsWith(NAMESPACE)
      ? key
      : `${NAMESPACE}${key}`
  }

  async getItem<T>(key: string): Promise<T | null> {
    return (this.data.get(this.makeKey(key)) as T | undefined) ?? null
  }

  async setItem(key: string, value: unknown): Promise<void> {
    this.data.set(this.makeKey(key), value)
  }

  async getItemRaw<T>(key: string): Promise<T | null> {
    return this.getItem<T>(key)
  }

  async setItemRaw(key: string, value: unknown): Promise<void> {
    return this.setItem(key, value)
  }

  async removeItem(key: string): Promise<void> {
    this.data.delete(this.makeKey(key))
  }

  async getKeys(base = ''): Promise<string[]> {
    return [
      ...this.data.keys(),
    ].filter(key => key.startsWith(base))
  }
}

/**
 * The quirk itself, pinned.
 *
 * If `unstorage` ever makes `indexedb` honour its base, the first expectation fails and the NOTICE in `storage.ts`
 * (and the scan workaround around it) can be deleted. Until then, this documents why the port cannot hand its
 * prefix to `getKeys`.
 */
describe('the backend shape the port exists for', () => {
  it('does not honour a base for `indexedb`, and composes keys with `:` separators', async () => {
    const backend = new IndexedDbShapedBackend()
    await backend.setItem('local:model-drivers.models.model_a', { modelId: 'model_a' })

    expect(await backend.getKeys('local:model-drivers.models.')).toEqual([])
    expect(await backend.getKeys(NAMESPACE)).toEqual(['local:airi-local:model-drivers.models.model_a'])
  })
})

/**
 * Both backends, run through the same suite.
 *
 * A loop rather than `describe.each`: the fallback runner this repo's sandbox uses (`scripts/run-suites.mjs` in
 * `stage-renderer-sdk`) implements the `vitest` subset these suites need, and `each` is not in it.
 */
const BACKENDS: Array<[label: string, create: () => UnstorageLike]> = [
  [
    'indexedb-shaped',
    () => new IndexedDbShapedBackend(),
  ],
  [
    'contract-honouring',
    () => new HonestBackend(),
  ],
]

for (const [label, createBackend] of BACKENDS) {
  describe(`createUnstoragePort over a ${label} backend`, () => {
    async function seeded() {
      const backend = createBackend()
      const port = createUnstoragePort(backend)
      // A host-record key as P3-D24 names it, a driver-namespace key, and one key from another subsystem that still
      // uses `/` — the port has to keep all three readable, because only the model-driver spaces moved to dots.
      await port.set('model-drivers.models.model_a', { modelId: 'model_a' })
      await port.set('model-drivers.models.model_b', { modelId: 'model_b' })
      await port.set('chat/sessions/session_a', 1)
      return { backend, port }
    }

    it('lists every key under the namespace, dots kept and slashes restored', async () => {
      const { port } = await seeded()

      expect((await port.keys()).sort()).toEqual([
        'chat/sessions/session_a',
        'model-drivers.models.model_a',
        'model-drivers.models.model_b',
      ])
    })

    it('scopes a prefix scan to the subtree, and returns the prefix on each key', async () => {
      const { port } = await seeded()

      expect((await port.keys('model-drivers.models.')).sort()).toEqual([
        'model-drivers.models.model_a',
        'model-drivers.models.model_b',
      ])
      expect(await port.keys('nowhere/')).toEqual([])
    })

    it('keeps a dotted key byte-identical across the storage layer, and restores a slashed one', async () => {
      const { port } = await seeded()

      // The namespacing rule (P3-D24) exists for this: a dotted key is the same string in and out, while a slashed
      // key from another subsystem comes back needing the port's `:` → `/` restoration.
      expect(await port.keys('model-drivers.models.')).toEqual([
        'model-drivers.models.model_a',
        'model-drivers.models.model_b',
      ])
      expect(await port.keys('chat/')).toEqual(['chat/sessions/session_a'])
    })

    it('reads a listed key back', async () => {
      const { port } = await seeded()

      for (const key of await port.keys()) {
        // The contract the port exists for: a key it lists must be a key that `get` can re-read.
        expect(await port.get(key)).toBeDefined()
      }
    })

    it('carries an archive as bytes, and does not hand a base64 record back as one', async () => {
      const { backend, port } = await seeded()
      const archive = new Uint8Array([80, 75, 3, 4, 0, 255, 128])

      await port.setBytes('airi-driver.ai.moeru.airi.live2d.model.a.bytes', archive)

      // Bytes survive the whole layer unchanged — the backend stored the array, not a string, and no base64 prefix
      // appears anywhere in what it holds.
      const restored = await port.getBytes('airi-driver.ai.moeru.airi.live2d.model.a.bytes')
      expect(Array.from(restored as Uint8Array)).toEqual([80, 75, 3, 4, 0, 255, 128])
      expect((await backend.getItemRaw('local:airi-driver.ai.moeru.airi.live2d.model.a.bytes')) instanceof Uint8Array).toBe(true)

      // The old encoding is not silently upgraded: a key an earlier release wrote as base64 answers "no bytes", so
      // the driver reads it with `get` and decodes it itself.
      await port.set('airi-driver.ai.moeru.airi.live2d.model.b.bytes', 'UEsDBA==')
      expect(await port.getBytes('airi-driver.ai.moeru.airi.live2d.model.b.bytes')).toBeUndefined()

      // A byte key is still a listed key, so a driver's own enumeration (and its `purge`) reaches it.
      expect((await port.keys('airi-driver.ai.moeru.airi.live2d.')).sort()).toEqual([
        'airi-driver.ai.moeru.airi.live2d.model.a.bytes',
        'airi-driver.ai.moeru.airi.live2d.model.b.bytes',
      ])
    })

    it('gives one driver only its own keys, under the root the adapter adds', async () => {
      const { backend, port } = await seeded()
      const driver = createDriverStorage({ store: port, driverId: DRIVER_ID })

      await driver.set('model.alpha', { modelId: 'alpha' })
      await driver.set('model.alpha.bytes', 'AAAA')
      await driver.set('settings', 1)

      expect((await driver.keys()).sort()).toEqual(['model.alpha', 'model.alpha.bytes', 'settings'])
      expect(await driver.get('model.alpha')).toEqual({ modelId: 'alpha' })
      // The root is physical, and the driver never names it: it is added on the way in and stripped on the way out.
      expect((await port.keys(driverStoragePrefix(DRIVER_ID))).sort()).toEqual([
        `${driverStoragePrefix(DRIVER_ID)}model.alpha`,
        `${driverStoragePrefix(DRIVER_ID)}model.alpha.bytes`,
        `${driverStoragePrefix(DRIVER_ID)}settings`,
      ])
      expect(await port.keys(driverStoragePrefix('ai.moeru.airi.other'))).toEqual([])
      expect((await backend.getKeys(NAMESPACE)).length).toBe(6)
    })

    it('composes the host stores on the same primitives', async () => {
      const backend = createBackend()
      const host = createRendererHostStorage(backend)

      const created = await host.records.models.create({
        modelId: 'model_a',
        displayName: 'Alpha',
        importedAt: Date.now(),
        modelDriverId: DRIVER_ID,
      })
      expect(created.ok).toBe(true)

      // Listing goes through `port.keys(prefix)`; before the scan was fixed this returned nothing at all, which is
      // what made a bound card look unbound and a driver holding models look empty.
      expect(await host.records.models.list()).toHaveLength(1)
      expect(await host.records.models.get('model_a')).toMatchObject({ displayName: 'Alpha' })
    })
  })
}

describe('createUnstoragePort with an explicit namespace', () => {
  it('strips the namespace it was given, not a hard-coded one', async () => {
    // A backend that stores whatever key it is handed: the `outbox:` mount is a different namespace and a different
    // driver base, and the port has to be told both rather than assume `local:`/`airi-local`.
    const store = new Map<string, unknown>()
    const backend: UnstorageLike = {
      async getItem<T>(key: string) {
        return (store.get(key) as T | undefined) ?? null
      },
      async setItem(key, value) {
        store.set(key, value)
      },
      async getItemRaw<T>(key: string) {
        return (store.get(key) as T | undefined) ?? null
      },
      async setItemRaw(key, value) {
        store.set(key, value)
      },
      async removeItem(key) {
        store.delete(key)
      },
      async getKeys(base = '') {
        return [
          ...store.keys(),
        ].filter(key => key.startsWith(base))
      },
    }
    const port: WindowStorage = createUnstoragePort(backend, { namespace: 'outbox:', driverBase: 'airi-sync-queue' })

    await port.set('queue/model_drivers/card_a', { action: 'upsert' })

    expect(store.has('outbox:queue/model_drivers/card_a')).toBe(true)
    expect(await port.keys()).toEqual(['queue/model_drivers/card_a'])
    expect(await port.keys('queue/model_drivers/')).toEqual(['queue/model_drivers/card_a'])
  })
})
