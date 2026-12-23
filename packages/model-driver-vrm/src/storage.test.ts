/**
 * The storage layer against an in-memory `HostStorageInterface`.
 *
 * The interesting assertions are the ones the contract's failure modes depend on: bytes round-trip through
 * `setBytes`/`getBytes` **and** the base64 fallback read (P3-D32), a record write is what makes a model
 * visible to `listModels` (so an interrupted import stays invisible), a profile removal leaves the record's
 * profile list alone only until `removeProfile` cleans it, and `purgeAll` deletes exactly this namespace.
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { describe, expect, it } from 'vitest'

import { normalizeProfileBody } from './profile'
import {
  base64ToBytes,
  bytesToBase64,
  listModelRecords,
  listVrmaRecords,
  modelBytesKey,
  modelRecordKey,
  purgeAll,
  readModelBytes,
  readModelRecord,
  readProfile,
  readVrmaBytes,
  removeModelRecord,
  removeProfile,
  vrmaRecordKey,
  writeModelBytes,
  writeModelPreview,
  writeModelRecord,
  writeProfile,
  writeVrmaBytes,
  writeVrmaRecord,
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
  name: 'Alicia',
  importedAt: 1000,
  byteSize: 42,
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  expressions: [
    { key: 'happy', label: 'happy' },
  ],
  animations: [
    {
      key: 'clip#0',
      label: 'Idle',
      source: 'clip' as const,
      clipIndex: 0,
    },
  ],
  meshes: ['Face'],
}

describe('vrm storage', () => {
  it('round-trips a record through the namespaced key', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    expect([
      ...storage.rows.keys(),
    ]).toEqual([
      modelRecordKey('model_1'),
    ])
    const read = await readModelRecord(storage, 'model_1')
    expect(read?.name).toBe('Alicia')
  })

  it('lists only model records, never bytes or profile rows', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeModelBytes(storage, 'model_1', new Uint8Array([1, 2, 3]))
    await writeProfile(storage, 'model_1', { profileId: 'profile_1', name: 'Default', body: {} })
    const records = await listModelRecords(storage)
    expect(records).toHaveLength(1)
    expect(records[0]?.modelId).toBe('model_1')
  })

  it('round-trips bytes, and reads the base64 fallback a synced replica may hold (P3-D32)', async () => {
    const storage = fakeStorage()
    await writeModelBytes(storage, 'model_1', new Uint8Array([0, 127, 255]))
    const direct = await readModelBytes(storage, 'model_1')
    expect([
      ...(direct ?? []),
    ]).toEqual([0, 127, 255])

    // Replace the binary row with its base64 twin, as a BYOS replica written before `setBytes` existed would.
    storage.rows.delete(modelBytesKey('model_1'))
    storage.rows.set(modelBytesKey('model_1'), bytesToBase64(new Uint8Array([0, 127, 255])))
    const fallback = await readModelBytes(storage, 'model_1')
    expect([
      ...(fallback ?? []),
    ]).toEqual([0, 127, 255])

    expect([
      ...base64ToBytes(bytesToBase64(new Uint8Array([9, 8, 7]))),
    ]).toEqual([9, 8, 7])
  })

  it('attaches a preview to an existing record and answers false for a missing one (D-8)', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    // The once-only rule lives in the mount that captures (`writePreviewIfNeeded`), not here: the storage helper
    // is a plain one-field read-modify-write, and a missing record — model removed mid-capture — is the false.
    expect(await writeModelPreview(storage, 'model_1', 'data:image/webp;first')).toBe(true)
    expect(await writeModelPreview(storage, 'model_1', 'data:image/webp;second')).toBe(true)
    const record = await readModelRecord(storage, 'model_1')
    expect(record?.preview).toBe('data:image/webp;second')
    expect(await writeModelPreview(storage, 'model_gone', 'data:image/webp;x')).toBe(false)
  })

  it('keeps the record when a profile row is removed, and the two delete paths are independent', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeModelBytes(storage, 'model_1', new Uint8Array([1]))
    await writeProfile(storage, 'model_1', { profileId: 'profile_1', name: 'Default', body: {} })

    await removeProfile(storage, 'model_1', 'profile_1')
    expect(await readProfile(storage, 'model_1', 'profile_1')).toBeUndefined()
    expect(await readModelRecord(storage, 'model_1')).toBeDefined()
    expect(await readModelBytes(storage, 'model_1')).toBeDefined()

    await removeModelRecord(storage, 'model_1')
    expect(await readModelRecord(storage, 'model_1')).toBeUndefined()
    expect(storage.rows.has(modelBytesKey('model_1'))).toBe(false)
  })

  it('scans VRMAs per model without crossing into another model or the byte rows', async () => {
    const storage = fakeStorage()
    await writeVrmaRecord(storage, 'model_1', {
      vrmaId: 'wave',
      name: 'Wave',
      byteSize: 10,
      createdAt: 1,
    })
    await writeVrmaBytes(storage, 'model_1', 'wave', new Uint8Array([5]))
    await writeVrmaRecord(storage, 'model_2', {
      vrmaId: 'bow',
      name: 'Bow',
      byteSize: 12,
      createdAt: 2,
    })
    const first = await listVrmaRecords(storage, 'model_1')
    expect(first.map(record => record.vrmaId)).toEqual(['wave'])
    const bytes = await readVrmaBytes(storage, 'model_1', 'wave')
    expect([
      ...(bytes ?? []),
    ]).toEqual([5])
    // The record keys are namespaced by model, so a listing for model_2 never sees model_1's row.
    expect((await listVrmaRecords(storage, 'model_2')).map(record => record.vrmaId)).toEqual(['bow'])
    expect(storage.rows.has(vrmaRecordKey('model_1', 'wave'))).toBe(true)
  })

  it('purges every key in the driver-scoped store', async () => {
    const storage = fakeStorage()
    await writeModelRecord(storage, RECORD)
    await writeModelBytes(storage, 'model_1', new Uint8Array([1]))
    // The host hands each driver its own storage port — everything in it is this driver's, so `purge` sweeps
    // the whole namespace (RFC §5.10); there is no foreign key here to spare.
    await purgeAll(storage)
    expect(await storage.keys()).toEqual([])
  })

  it('reads a profile body as the shape the view draws', async () => {
    const storage = fakeStorage()
    await writeProfile(storage, 'model_1', {
      profileId: 'profile_1',
      name: 'Close-up',
      body: normalizeProfileBody({ scale: 0.8, rotationY: 999, expression: 'happy' }),
    })
    const profile = await readProfile(storage, 'model_1', 'profile_1')
    expect(profile?.body.scale).toBe(0.8)
    // Clamped on the way in, stored clamped: the record is the truth a second window reads.
    expect(profile?.body.rotationY).toBe(360)
  })
})
