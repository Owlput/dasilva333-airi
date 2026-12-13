import type { HostStorageInterface, ModelDriverLegacyHandoverEntry } from '@proj-airi/stage-renderer-sdk'

/**
 * The retained legacy entry and the revert payload (D-16, D-9).
 *
 * The suite runs the real JSZip in Node: an MMD handover is the only one whose payload is an *archive* that
 * must expand back into the legacy file-set shape, and "move, never copy" only holds if the expansion round-
 * trips. The guard rails (schema, driver id, identity conflict, idempotence) are the answers `migrate` must
 * never get wrong — each is a way a migration could silently orphan a model.
 */
import JSZip from 'jszip'

import { ContractFailureCode, LEGACY_HANDOVER_SCHEMA_VERSION } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  listRetainedLegacyEntries,
  migrateMMDEntry,
  readRetainedLegacyEntry,
  removeRetainedLegacyEntry,
  restoreMMDLegacyPayload,
  unusedLegacyMembers,
} from './legacy'
import { MMD_DRIVER_ID } from './manifest'
import { writeModelBytes, writeModelRecord } from './storage'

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
      return value instanceof Uint8Array ? value : undefined
    },
    async setBytes(key: string, value: Uint8Array) {
      rows.set(key, value)
    },
    async keys() {
      return [...rows.keys()]
    },
    watch<T>(_key: string, _handler: (value: T | undefined) => void) {
      return () => {}
    },
    async remove(key: string) {
      rows.delete(key)
    },
  }
}

function entryWith(overrides: Partial<ModelDriverLegacyHandoverEntry> = {}): ModelDriverLegacyHandoverEntry {
  return {
    schemaVersion: LEGACY_HANDOVER_SCHEMA_VERSION,
    driverId: MMD_DRIVER_ID,
    modelId: 'model_1',
    legacyModelId: 'legacy-miku',
    createdAt: 1000,
    meta: { name: 'Miku' },
    settings: { values: {} },
    files: [
      { name: 'miku.pmx', bytes: new TextEncoder().encode('PMX 2.1 header') },
      { name: 'body.png', bytes: new Uint8Array([1, 2, 3]) },
    ],
    // The spread of a Partial never re-proves the required members; the literal above always supplies them.
    ...overrides,
  } as ModelDriverLegacyHandoverEntry
}

describe('migrateMMDEntry guards', () => {
  it('refuses a foreign schema version and a foreign driver id', async () => {
    const storage = fakeStorage()
    const wrongSchema = await migrateMMDEntry(storage, entryWith({ schemaVersion: (LEGACY_HANDOVER_SCHEMA_VERSION + 1) as typeof LEGACY_HANDOVER_SCHEMA_VERSION }))
    expect(!wrongSchema.ok && wrongSchema.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    const wrongDriver = await migrateMMDEntry(storage, entryWith({ driverId: 'ai.moeru.airi.vrm' }))
    expect(!wrongDriver.ok && wrongDriver.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    expect(storage.rows.size).toBe(0)
  })

  it('refuses an entry missing either identity half', async () => {
    const storage = fakeStorage()
    const missing = await migrateMMDEntry(storage, entryWith({ legacyModelId: '' }))
    expect(!missing.ok && missing.error.code).toBe(ContractFailureCode.INVALID_ENVELOPE)
  })

  it('retains and answers every unused member it will never interpret', async () => {
    const storage = fakeStorage()
    const report = await migrateMMDEntry(storage, entryWith({
      url: 'https://example.test/miku.json',
      prompt: 'legacy prompt',
      outfits: [{ id: 'school' }],
      assets: [{ key: 'mmd-motion-1', name: 'wave.vmd', bytes: new Uint8Array([1]) }],
      settings: { values: { 'settings/mmd/scale': 0.2, 'settings/mmd/cameraFov': 40 } },
    }))
    expect(report.ok && report.value.retained).toBe(true)
    expect(report.ok && report.value.unused).toEqual([
      'url',
      'outfits',
      'assets',
      'prompt',
      'settings.values.settings/mmd/cameraFov',
      'settings.values.settings/mmd/scale',
    ])
    expect(report.ok ? (report.value.warnings ?? []).length : -1).toBe(3)
    // A `url` only warns when there are no bytes behind it — that is the case with nothing to import.
    const preset = await migrateMMDEntry(fakeStorage(), entryWith({ url: 'https://example.test/miku.json', files: undefined }))
    expect(preset.ok ? (preset.value.warnings ?? []).some(warning => /URL or preset/.test(warning)) : false).toBe(true)
    const retained = await readRetainedLegacyEntry(storage, 'model_1')
    expect(retained?.url).toBe('https://example.test/miku.json')
    expect(retained?.files?.[0]?.base64).toBeTruthy()
  })

  it('is idempotent: a repeat keeps the first write and answers the same shape', async () => {
    const storage = fakeStorage()
    const first = await migrateMMDEntry(storage, entryWith())
    const before = await readRetainedLegacyEntry(storage, 'model_1')
    const second = await migrateMMDEntry(storage, entryWith())
    const after = await readRetainedLegacyEntry(storage, 'model_1')
    expect(second.ok && second.value).toEqual(first.ok && first.value)
    expect(after?.retainedAt).toBe(before?.retainedAt)
  })

  it('refuses a different legacy origin under the same minted id', async () => {
    const storage = fakeStorage()
    await migrateMMDEntry(storage, entryWith())
    const conflict = await migrateMMDEntry(storage, entryWith({ legacyModelId: 'other-origin' }))
    expect(!conflict.ok && conflict.error.code).toBe(ContractFailureCode.MODEL_ID_CONFLICT)
  })
})

describe('unusedLegacyMembers', () => {
  it('names nothing on a minimal file handover', () => {
    expect(unusedLegacyMembers(entryWith())).toEqual([])
  })

  it('names the raw value records the legacy window-global kept', () => {
    const unused = unusedLegacyMembers(entryWith({ values: { scale: 0.2, offset: { x: 1 } } }))
    expect(unused).toEqual(['values.offset', 'values.scale'])
  })
})

describe('restoreMMDLegacyPayload', () => {
  it('fails when nothing was retained (no legacy identity to restore)', async () => {
    const result = await restoreMMDLegacyPayload(fakeStorage(), 'model_1')
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.ASSET_MISSING)
  })

  it('returns the retained files verbatim before an import has happened', async () => {
    const storage = fakeStorage()
    await migrateMMDEntry(storage, entryWith({ assets: [{ key: 'mmd-motion-1', name: 'wave.vmd', bytes: new Uint8Array([7]) }] }))
    const restored = await restoreMMDLegacyPayload(storage, 'model_1')
    expect(restored.ok).toBe(true)
    if (!restored.ok)
      return
    expect(restored.value.driverId).toBe(MMD_DRIVER_ID)
    expect(restored.value.legacyModelId).toBe('legacy-miku')
    expect(restored.value.files?.map(file => file.name)).toEqual(['miku.pmx', 'body.png'])
    expect([...(restored.value.files?.[0].bytes ?? [])]).toEqual([...new TextEncoder().encode('PMX 2.1 header')])
    expect(restored.value.assets?.[0]?.key).toBe('mmd-motion-1')
  })

  it('expands the live archive instead, model first, renamed back to the legacy id', async () => {
    const storage = fakeStorage()
    await migrateMMDEntry(storage, entryWith())
    const zip = new JSZip()
    zip.file('textures/body.png', new Uint8Array([9, 9]))
    zip.file('model/racing.pmx', new TextEncoder().encode('PMX live copy'))
    await writeModelBytes(storage, 'model_1', new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })))
    await writeModelRecord(storage, {
      modelId: 'model_1',
      name: 'Miku',
      importedAt: 1,
      byteSize: 1,
      format: 'zip',
      textureCount: 1,
      profiles: [],
      morphs: [],
      resolvedSlots: [],
      gazeBones: [],
      motions: [],
    })
    const restored = await restoreMMDLegacyPayload(storage, 'model_1')
    if (!restored.ok)
      throw new Error('restore failed')
    expect(restored.value.files?.[0].name).toBe('legacy-miku.pmx')
    expect(new TextDecoder().decode(restored.value.files?.[0].bytes)).toBe('PMX live copy')
    expect(restored.value.files?.map(file => file.name).slice(1)).toEqual(['textures/body.png'])
    // The retained entry survives the restore so the model can be migrated again (contract §5.9).
    expect(await readRetainedLegacyEntry(storage, 'model_1')).toBeDefined()
  })

  it('a corrupt live archive falls back to the retained copy, not to an error', async () => {
    const storage = fakeStorage()
    await migrateMMDEntry(storage, entryWith())
    await writeModelBytes(storage, 'model_1', new Uint8Array([0, 1, 2, 3]))
    const restored = await restoreMMDLegacyPayload(storage, 'model_1')
    if (!restored.ok)
      throw new Error('restore failed')
    // expandArchive answers [] and the caller treats that as "no live files"? It falls to `files.length > 0`
    // only when the retained copy is absent; retained files stand here.
    expect(restored.value.files?.map(file => file.name)).toEqual(['miku.pmx', 'body.png'])
  })
})

describe('list and remove', () => {
  it('lists every retained entry and removes one', async () => {
    const storage = fakeStorage()
    await migrateMMDEntry(storage, entryWith())
    await migrateMMDEntry(storage, entryWith({ modelId: 'model_2', legacyModelId: 'legacy-2' }))
    expect((await listRetainedLegacyEntries(storage)).length).toBe(2)
    await removeRetainedLegacyEntry(storage, 'model_1')
    expect((await listRetainedLegacyEntries(storage)).map(entry => entry.modelId)).toEqual(['model_2'])
  })
})
