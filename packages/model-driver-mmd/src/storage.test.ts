/**
 * The storage layer against an in-memory `HostStorageInterface`.
 *
 * The interesting assertions are the ones the contract's failure modes depend on: bytes round-trip through
 * `setBytes`/`getBytes` **and** the base64 fallback read (P3-D32), a record write is what makes a model
 * visible to `listModels` (so an interrupted import stays invisible), motion scanning keeps `.bytes` rows out
 * of the list, the catalogue merge writes only on change, and `purgeAll` deletes exactly this namespace.
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { describe, expect, it } from 'vitest'

import {
  base64ToBytes,
  bytesToBase64,
  listModelRecords,
  listMotionRecords,
  modelBytesKey,
  modelRecordKey,
  motionBytesKey,
  motionRecordKey,
  purgeAll,
  readModelBytes,
  readModelRecord,
  readMotionBytes,
  readProfile,
  removeModelRecord,
  removeMotion,
  removeProfile,
  writeModelBytes,
  writeModelCatalogue,
  writeModelPreview,
  writeModelRecord,
  writeMotionBytes,
  writeMotionRecord,
  writeProfile,
} from './storage'

interface FakeStorage extends HostStorageInterface {
  rows: Map<string, unknown>
}

function fakeStorage(): FakeStorage {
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

const RECORD = {
  modelId: 'model_1',
  name: 'Miku',
  importedAt: 1000,
  byteSize: 42,
  format: 'zip' as const,
  textureCount: 7,
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  morphs: [
    { name: '笑い', slot: 'smile' },
  ],
  resolvedSlots: ['smile'],
  gazeBones: ['左目', '右目', '頭'],
  motions: [],
}

describe('mmd storage', () => {
  it('round-trips a record through the namespaced key', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    expect([
      ...storage.rows.keys(),
    ]).toEqual([
      modelRecordKey('model_1'),
    ])
    const read = await readModelRecord(storage, 'model_1')
    expect(read?.name).toBe('Miku')
  })

  it('lists only model records, never bytes, profiles, motions or prompts', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeModelBytes(storage, 'model_1', new Uint8Array([1]))
    await writeProfile(storage, 'model_1', { profileId: 'profile_1', name: 'Default', body: {} })
    await writeMotionRecord(storage, 'model_1', {
      motionId: 'wave',
      name: 'wave',
      byteSize: 1,
      createdAt: 1,
    })
    await storage.set(`model.model_1.profile.profile_1.prompt`, { version: 1 })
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
    // A backup restored `model.{id}.bytes` as text; the read must still answer bytes.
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
    expect(record?.name).toBe('Miku')
  })

  it('writes the catalogue once: identical discovery does not rewrite', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    const discovered = {
      morphs: [
        { name: '笑い', slot: 'smile' },
      ],
      resolvedSlots: ['smile'],
      gazeBones: ['左目', '右目', '頭'],
    }
    expect(await writeModelCatalogue(storage, 'model_1', discovered)).toBe(false)
    expect(await writeModelCatalogue(storage, 'model_1', {
      ...discovered,
      materials: ['肌'],
    })).toBe(true)
    expect((await readModelRecord(storage, 'model_1'))?.materials).toEqual(['肌'])
    expect(await writeModelCatalogue(storage, 'gone', discovered)).toBe(false)
  })

  it('scans motion records without their bytes rows and sorts by createdAt', async () => {
    const storage = fakeStorage()
    await writeMotionRecord(storage, 'model_1', {
      motionId: 'b',
      name: 'B',
      byteSize: 2,
      createdAt: 20,
    })
    await writeMotionBytes(storage, 'model_1', 'b', new Uint8Array([1, 2]))
    await writeMotionRecord(storage, 'model_1', {
      motionId: 'a',
      name: 'A',
      byteSize: 1,
      createdAt: 10,
    })
    const list = await listMotionRecords(storage, 'model_1')
    expect(list.map(record => record.motionId)).toEqual(['a', 'b'])
    // The bytes row lives under a nested key and must not surface as a record.
    expect(storage.rows.has(motionBytesKey('model_1', 'b'))).toBe(true)
  })

  it('round-trips motion bytes with the same base64 fallback', async () => {
    const storage = fakeStorage()
    await writeMotionBytes(storage, 'model_1', 'wave', new Uint8Array([9]))
    expect([
      ...(await readMotionBytes(storage, 'model_1', 'wave')) ?? [],
    ]).toEqual([9])
    const restored = fakeStorage()
    await restored.set(motionBytesKey('model_1', 'wave'), bytesToBase64(new Uint8Array([8])))
    expect([
      ...(await readMotionBytes(restored, 'model_1', 'wave')) ?? [],
    ]).toEqual([8])
  })

  it('removes both halves of a motion', async () => {
    const storage = fakeStorage()
    await writeMotionRecord(storage, 'model_1', {
      motionId: 'wave',
      name: 'wave',
      byteSize: 1,
      createdAt: 1,
    })
    await writeMotionBytes(storage, 'model_1', 'wave', new Uint8Array([1]))
    await removeMotion(storage, 'model_1', 'wave')
    expect(storage.rows.has(motionRecordKey('model_1', 'wave'))).toBe(false)
    expect(storage.rows.has(motionBytesKey('model_1', 'wave'))).toBe(false)
  })

  it('removes a profile row without touching the record profile list (removeProfile is the only janitor)', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeProfile(storage, 'model_1', {
      profileId: 'profile_1',
      name: 'Default',
      body: { scale: 0.5 },
    })
    expect((await readProfile(storage, 'model_1', 'profile_1'))?.body).toEqual({ scale: 0.5 })
    await removeProfile(storage, 'model_1', 'profile_1')
    expect(await readProfile(storage, 'model_1', 'profile_1')).toBeUndefined()
    // The record still lists it; the provider's profile-cue path prunes that when the host deletes for real.
    expect((await readModelRecord(storage, 'model_1'))?.profiles).toHaveLength(1)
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
