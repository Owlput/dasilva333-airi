/**
 * The storage layer against an in-memory `HostStorageInterface`.
 *
 * The assertions the contract's failure modes depend on: bytes round-trip through `setBytes`/`getBytes`
 * **and** the base64 fallback read (P3-D32), a record write is what makes a model visible to `listModels`
 * (so an interrupted import stays invisible), the catalogue merge writes only on change, the profile-body
 * pair keeps live and stored separate until commit, and `purgeAll` deletes exactly this namespace.
 */
import type { HostSharedValueInterface, HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { describe, expect, it } from 'vitest'

import {
  base64ToBytes,
  bytesToBase64,
  commitProfileBody,
  listModelRecords,
  modelBytesKey,
  modelProfileKey,
  modelRecordKey,
  previewProfileBody,
  profileBodyLiveKey,
  purgeAll,
  readModelBytes,
  readModelRecord,
  readProfile,
  readProfileBody,
  removeModelRecord,
  removeProfile,
  watchProfileBody,
  writeModelBytes,
  writeModelCatalogue,
  writeModelPreview,
  writeModelRecord,
  writeProfile,
  writeProfileBody,
} from './storage'

function fakeStorage(): HostStorageInterface & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>()
  return {
    rows,
    async get<T>(key: string) {
      return rows.get(key) as T | undefined
    },
    async set(key: string, value: unknown) {
      rows.set(key, value)
    },
    async getBytes(key: string) {
      const value = rows.get(key)
      return value instanceof Uint8Array
        ? value
        : undefined
    },
    async setBytes(key: string, value: Uint8Array) {
      rows.set(key, value)
    },
    async keys() {
      return [
        ...rows.keys(),
      ]
    },
    watch<T>(_key: string, _handler: (value: T | undefined) => void) {
      return () => {}
    },
    async remove(key: string) {
      rows.delete(key)
    },
  }
}

function fakeShared(): HostSharedValueInterface & { live: Map<string, unknown> } {
  const live = new Map<string, unknown>()
  return {
    live,
    get<T>(key: string) {
      return live.get(key) as T | undefined
    },
    set(key: string, value: unknown) {
      live.set(key, value)
    },
    remove(key: string) {
      live.delete(key)
    },
    watch<T>(_key: string, handler: (value: T | undefined) => void) {
      // One key watched at a time is all these tests need; the settings suite covers delivery discipline.
      return () => {
        void handler
      }
    },
    sync() {},
  }
}

const RECORD = {
  modelId: 'model_1',
  name: 'Sakura',
  importedAt: 1000,
  byteSize: 42,
  spineVersion: '4.2',
  variants: [
    {
      name: 'default',
      layout: {
        skeletonPath: 'sakura.skel',
        skeletonFormat: 'binary' as const,
        atlasPath: 'sakura.atlas',
        texturePaths: ['sakura.png'],
      },
      premultipliedAlpha: true,
    },
  ],
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  animations: [],
  skins: [],
  resolvedEmotions: [],
}

describe('spine storage', () => {
  it('round-trips a record through the namespaced key', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    expect([
      ...storage.rows.keys(),
    ]).toEqual([
      modelRecordKey('model_1'),
    ])
    const read = await readModelRecord(storage, 'model_1')
    expect(read?.name).toBe('Sakura')
    expect(read?.variants[0].layout.skeletonPath).toBe('sakura.skel')
  })

  it('lists only model records, never bytes, profiles, bodies or prompts', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeModelBytes(storage, 'model_1', new Uint8Array([1]))
    await writeProfile(storage, 'model_1', { profileId: 'profile_1', name: 'Default', body: {} })
    await storage.set(profileBodyLiveKey('model_1', 'profile_1'), { scale: 2 })
    await storage.set(modelProfileKey('model_1', 'profile_1'), { name: 'ghost' })
    const models = await listModelRecords(storage)
    expect(models.map(model => model.modelId)).toEqual(['model_1'])
  })

  it('removes a record and leaves the row list honest', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await removeModelRecord(storage, 'model_1')
    expect(await readModelRecord(storage, 'model_1')).toBeUndefined()
    expect(await listModelRecords(storage)).toEqual([])
  })

  it('round-trips bytes and falls back to a base64 string row (P3-D32)', async () => {
    const storage = fakeStorage()
    await writeModelBytes(storage, 'model_1', new Uint8Array([0x50, 0x4B, 0x03, 0x04]))
    expect([
      ...(await readModelBytes(storage, 'model_1')) ?? [],
    ]).toEqual([0x50, 0x4B, 0x03, 0x04])
    const restored = fakeStorage()
    await restored.set(modelBytesKey('model_1'), bytesToBase64(new Uint8Array([4, 5, 6])))
    expect([
      ...(await readModelBytes(restored, 'model_1')) ?? [],
    ]).toEqual([4, 5, 6])
  })

  it('base64 round-trips a chunked payload', () => {
    const bytes = new Uint8Array(70000).map((_, index) => index % 256)
    expect([
      ...base64ToBytes(bytesToBase64(bytes)),
    ]).toEqual([...bytes])
  })

  it('attaches a preview only to an existing record (P3-D21)', async () => {
    const storage = fakeStorage()
    expect(await writeModelPreview(storage, 'model_1', 'data:,x')).toBe(false)
    await writeModelRecord(storage, RECORD)
    expect(await writeModelPreview(storage, 'model_1', 'data:,x')).toBe(true)
    const record = await readModelRecord(storage, 'model_1')
    expect(record?.preview).toBe('data:,x')
    expect(record?.name).toBe('Sakura')
  })

  it('writes the catalogue only on change, and never for a missing record', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    const discovered = {
      animations: [
        { name: 'idle', durationMs: 1200 },
      ],
      skins: ['default', 'Normal'],
      resolvedEmotions: ['happy'],
    }
    expect(await writeModelCatalogue(storage, 'model_1', discovered)).toBe(true)
    expect(await writeModelCatalogue(storage, 'model_1', discovered)).toBe(false)
    expect(await writeModelCatalogue(storage, 'model_1', {
      ...discovered,
      skins: ['default'],
    })).toBe(true)
    expect((await readModelRecord(storage, 'model_1'))?.skins).toEqual(['default'])
    expect(await writeModelCatalogue(storage, 'gone', discovered)).toBe(false)
  })

  it('keeps profile rows and bodies apart until a commit joins them (P3-D28)', async () => {
    const storage = fakeStorage()
    const sharedValue = fakeShared()
    const store = { storage, sharedValue }
    await writeProfile(storage, 'model_1', {
      profileId: 'profile_1',
      name: 'Default',
      body: { scale: 1 },
    })

    previewProfileBody(store, 'model_1', 'profile_1', { scale: 1.5, variant: 'school' })
    // Live moved, storage did not.
    expect((await readProfileBody(store, 'model_1', 'profile_1'))?.scale).toBe(1.5)
    expect((await readProfile(storage, 'model_1', 'profile_1'))?.body).toEqual({ scale: 1 })

    const committed = await commitProfileBody(store, 'model_1', 'profile_1')
    expect(committed).toMatchObject({ scale: 1.5, variant: 'school' })
    expect((await readProfile(storage, 'model_1', 'profile_1'))?.body).toMatchObject({ scale: 1.5 })
    // The profile's own name survives a body rewrite.
    expect((await readProfile(storage, 'model_1', 'profile_1'))?.name).toBe('Default')
  })

  it('commit with nothing live is a no-op, and a missing profile answers undefined', async () => {
    const storage = fakeStorage()
    const store = {
      storage,
      sharedValue: fakeShared(),
    }
    expect(await commitProfileBody(store, 'model_1', 'profile_1')).toBeUndefined()
    store.sharedValue.set(profileBodyLiveKey('model_1', 'profile_1'), { scale: 2 })
    expect(await commitProfileBody(store, 'model_1', 'profile_1')).toBeUndefined()
    expect(storage.rows.has(modelProfileKey('model_1', 'profile_1'))).toBe(false)
  })

  it('writeProfileBody does not invent a profile row', async () => {
    const storage = fakeStorage()
    expect(await writeProfileBody(storage, 'model_1', 'profile_1', { scale: 2 })).toBeUndefined()
  })

  it('removes a profile row without touching the record profile list', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeProfile(storage, 'model_1', {
      profileId: 'profile_1',
      name: 'Default',
      body: { scale: 0.5 },
    })
    await removeProfile(storage, 'model_1', 'profile_1')
    expect(await readProfile(storage, 'model_1', 'profile_1')).toBeUndefined()
    expect((await readModelRecord(storage, 'model_1'))?.profiles).toHaveLength(1)
  })

  it('readProfileBody falls back to the stored body when nothing is live', async () => {
    const storage = fakeStorage()
    const store = {
      storage,
      sharedValue: fakeShared(),
    }
    await writeProfile(storage, 'model_1', {
      profileId: 'profile_1',
      name: 'Default',
      body: { idle: 'stand' },
    })
    expect(await readProfileBody(store, 'model_1', 'profile_1')).toMatchObject({ idle: 'stand' })
    expect(await readProfileBody(store, 'model_1', 'gone')).toBeUndefined()
  })

  it('watchProfileBody hands back an unsubscribe', () => {
    const store = {
      storage: fakeStorage(),
      sharedValue: fakeShared(),
    }
    const unsubscribe = watchProfileBody(store, 'model_1', 'profile_1', () => {})
    expect(typeof unsubscribe).toBe('function')
    expect(() => unsubscribe()).not.toThrow()
  })

  it('purgeAll empties the store handed to it — the host scopes that store to this driver (RFC §5.10)', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeModelBytes(storage, 'model_1', new Uint8Array([1]))
    await storage.set('settings.view', {})
    await purgeAll(storage)
    expect([
      ...storage.rows.keys(),
    ]).toEqual([])
  })
})
