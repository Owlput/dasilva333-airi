/**
 * Retaining a legacy entry, and handing it back for a revert (D-16, D-9, §6.5 step 3).
 *
 * The port is a memory implementation, so this runs in Node. What it proves: the payload lands in the driver's
 * own storage and nowhere else, a repeat is a no-op rather than a second copy, a conflicting legacy id is
 * refused instead of silently replacing an origin a revert might need, and a restore answers the legacy id
 * plus the bytes — from the imported row when there is one, from the retained copy otherwise.
 */
import type { HostStorageInterface, ModelDriverLegacyHandoverEntry } from '@proj-airi/stage-renderer-sdk'

import { ContractFailureCode, LEGACY_HANDOVER_SCHEMA_VERSION } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  listRetainedLegacyEntries,
  migrateVRMEntry,
  readRetainedLegacyEntry,
  removeRetainedLegacyEntry,
  restoreVRMLegacyPayload,
  unusedLegacyMembers,
} from './legacy'
import { writeModelBytes } from './storage'

function memoryStorage(): HostStorageInterface & { dump: () => Record<string, unknown> } {
  const values = new Map<string, unknown>()
  return {
    get: <T>(key: string) => Promise.resolve(values.get(key) as T | undefined),
    set: async <T>(key: string, value: T) => {
      values.set(key, value)
    },
    getBytes: (key: string) => {
      const value = values.get(key)
      return Promise.resolve(value instanceof Uint8Array ? value : undefined)
    },
    setBytes: async (key: string, bytes: Uint8Array) => {
      values.set(key, bytes)
    },
    remove: (key: string) => {
      values.delete(key)
      return Promise.resolve()
    },
    keys: () => Promise.resolve([...values.keys()]),
    watch: () => () => {},
    dump: () => Object.fromEntries(values),
  }
}

function handover(overrides: Partial<ModelDriverLegacyHandoverEntry> = {}): ModelDriverLegacyHandoverEntry {
  return {
    schemaVersion: LEGACY_HANDOVER_SCHEMA_VERSION,
    driverId: 'ai.moeru.airi.vrm',
    createdAt: 1_700_000_000_000,
    modelId: 'model_new',
    legacyModelId: 'display-model-3',
    meta: { name: 'Alicia', tags: ['vrm'] },
    settings: { selectedModelId: 'display-model-3', values: { vrmMaxFps: 30, vrmFollowSpeed: 4 } },
    values: { model: { scale: 1 } },
    placement: { x: 0, y: 0, scale: 1 },
    prompt: 'Old acting notes.',
    files: [
      { name: 'Alicia.vrm', mimeType: 'model/gltf-binary', bytes: new Uint8Array([103, 108, 84, 70]) },
    ],
    assets: [
      { key: 'vrm-motion-wave', name: 'wave.vrma', bytes: new Uint8Array([1, 2]) },
    ],
    ...overrides,
  }
}

describe('retaining a legacy VRM entry', () => {
  it('writes the entry under its minted model id and reports it retained', async () => {
    const storage = memoryStorage()
    const result = await migrateVRMEntry(storage, handover())

    expect(result.ok).toBe(true)
    if (!result.ok)
      return
    expect(result.value.retained).toBe(true)
    expect(Object.keys(storage.dump())).toEqual(['legacy.model_new'])

    const retained = await readRetainedLegacyEntry(storage, 'model_new')
    expect(retained?.legacyModelId).toBe('display-model-3')
    expect(retained?.settings?.values.vrmFollowSpeed).toBe(4)
    // The bytes are base64 because the storage port JSON-serializes values (same reason model bytes are).
    expect(retained?.files?.[0].base64).toBe('Z2xURg==')
    expect(retained?.assets?.[0].key).toBe('vrm-motion-wave')
  })

  it('answers a repeat as the same offer instead of writing a second copy', async () => {
    const storage = memoryStorage()
    await migrateVRMEntry(storage, handover())
    const first = await readRetainedLegacyEntry(storage, 'model_new')

    const again = await migrateVRMEntry(storage, handover({ files: [] }))
    expect(again.ok).toBe(true)
    const second = await readRetainedLegacyEntry(storage, 'model_new')
    expect(second).toEqual(first) // retainedAt preserved: a retry does not reset the retention
  })

  it('refuses a different legacy id under one minted model id', async () => {
    const storage = memoryStorage()
    await migrateVRMEntry(storage, handover())
    const conflict = await migrateVRMEntry(storage, handover({ legacyModelId: 'other-origin' }))
    expect(!conflict.ok && conflict.error.code).toBe(ContractFailureCode.MODEL_ID_CONFLICT)
  })

  it('rejects a foreign schema version and a foreign driver id', async () => {
    const storage = memoryStorage()
    const wrongSchema = await migrateVRMEntry(storage, handover({ schemaVersion: (LEGACY_HANDOVER_SCHEMA_VERSION + 1) as typeof LEGACY_HANDOVER_SCHEMA_VERSION }))
    expect(!wrongSchema.ok && wrongSchema.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    const wrongDriver = await migrateVRMEntry(storage, handover({ driverId: 'ai.moeru.airi.live2d' }))
    expect(!wrongDriver.ok && wrongDriver.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    expect(await storage.keys()).toHaveLength(0)
  })

  it('lists retained entries and can drop one', async () => {
    const storage = memoryStorage()
    await migrateVRMEntry(storage, handover())
    await migrateVRMEntry(storage, handover({ modelId: 'model_two', legacyModelId: 'origin-2' }))
    expect((await listRetainedLegacyEntries(storage)).map(entry => entry.modelId).sort())
      .toEqual(['model_new', 'model_two'])

    await removeRetainedLegacyEntry(storage, 'model_new')
    expect(await readRetainedLegacyEntry(storage, 'model_new')).toBeUndefined()
    expect(await readRetainedLegacyEntry(storage, 'model_two')).toBeDefined()
  })
})

describe('the VRM driver\'s unused-member honesty', () => {
  it('names every member it will never interpret', () => {
    const unused = unusedLegacyMembers(handover({ url: 'https://example.test/preset.vrm' }))
    expect(unused).toContain('url')
    expect(unused).toContain('prompt')
    expect(unused).toContain('assets')
    // The window-global legacy knobs (P3-D25): retained, never re-read. `vrmFollowSpeed` is precisely the key
    // this driver dropped — its own `settings.view` is a new vocabulary, not a migration mapping.
    expect(unused).toContain('settings.values.vrmFollowSpeed')
    expect(unused).toContain('settings.values.vrmMaxFps')
    expect(unused).toContain('values.model')
    // What the driver *does* consume is not on the list.
    expect(unused).not.toContain('meta')
    expect(unused).not.toContain('placement')
    expect(unused).not.toContain('files')
  })

  it('reports the url-only case as a warning, not a refusal', async () => {
    const storage = memoryStorage()
    const result = await migrateVRMEntry(storage, handover({ url: 'https://example.test/remote.vrm', files: [] }))
    expect(result.ok).toBe(true)
    if (result.ok)
      expect((result.value.warnings ?? []).join(' ')).toContain('no bytes to import')
  })
})

describe('restoring a legacy VRM payload', () => {
  it('prefers the imported row for bytes and keeps the retained entry alive', async () => {
    const storage = memoryStorage()
    await migrateVRMEntry(storage, handover())
    await writeModelBytes(storage, 'model_new', new Uint8Array([9, 9, 9]))

    const restored = await restoreVRMLegacyPayload(storage, 'model_new')
    expect(restored.ok).toBe(true)
    if (!restored.ok)
      return
    expect(restored.value.legacyModelId).toBe('display-model-3')
    expect(restored.value.files?.[0]?.name).toBe('display-model-3.vrm')
    expect([...(restored.value.files?.[0]?.bytes ?? [])]).toEqual([9, 9, 9])
    // The entry survives: a model can be migrated again after a revert (contract, not convenience).
    expect(await readRetainedLegacyEntry(storage, 'model_new')).toBeDefined()
  })

  it('falls back to the retained bytes when nothing was imported', async () => {
    const storage = memoryStorage()
    await migrateVRMEntry(storage, handover())
    const restored = await restoreVRMLegacyPayload(storage, 'model_new')
    expect(restored.ok).toBe(true)
    if (!restored.ok)
      return
    expect([...(restored.value.files?.[0]?.bytes ?? [])]).toEqual([103, 108, 84, 70])
    // The values the legacy path rendered from come back unchanged.
    expect(restored.value.values).toEqual({ model: { scale: 1 } })
    expect(restored.value.prompt).toBe('Old acting notes.')
    expect(restored.value.assets?.[0]?.key).toBe('vrm-motion-wave')
  })

  it('says there is nothing to restore for an unknown model', async () => {
    const storage = memoryStorage()
    const missing = await restoreVRMLegacyPayload(storage, 'model_never')
    expect(!missing.ok && missing.error.code).toBe(ContractFailureCode.ASSET_MISSING)
  })
})
