import type { HostStorageInterface, ModelDriverLegacyHandoverEntry } from '@proj-airi/stage-renderer-sdk'

/**
 * The retained legacy entry and the revert payload (D-16, D-9).
 *
 * Spine's revert differs from MMD's in one structural way: the legacy loader consumed the ZIP directly, so
 * the driver stores the archive itself and a revert **re-emits the live row's zip**, not an expansion of it.
 * The guard rails (schema, driver id, identity conflict, idempotence) are the answers `migrate` must never
 * get wrong — each is a way a migration could silently orphan a model. The conversion test covers D-9 from
 * the other side: legacy placement/values become a profile body here, never in the host.
 */
import JSZip from 'jszip'

import { ContractFailureCode, LEGACY_HANDOVER_SCHEMA_VERSION } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  convertLegacyProfileBody,
  inspectLegacyHandoverFiles,
  listRetainedLegacyEntries,
  migrateSpineEntry,
  readRetainedLegacyEntry,
  removeRetainedLegacyEntry,
  restoreSpineLegacyPayload,
  unusedLegacyMembers,
} from './legacy'
import { SPINE_DRIVER_ID } from './manifest'
import { writeModelBytes } from './storage'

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
    driverId: SPINE_DRIVER_ID,
    modelId: 'model_1',
    legacyModelId: 'legacy-sakura',
    createdAt: 1000,
    meta: { name: 'Sakura' },
    files: [
      { name: 'sakura.zip', bytes: new Uint8Array([0x50, 0x4B, 0x03, 0x04]) },
    ],
    // The spread of a Partial never re-proves the required members, but the literal above always supplies
    // them; the cast records that fact, not an escape from the shape.
    ...overrides,
  } as ModelDriverLegacyHandoverEntry
}

describe('migrateSpineEntry guards', () => {
  it('refuses a foreign schema version and a foreign driver id, writing nothing', async () => {
    const storage = fakeStorage()
    const wrongSchema = await migrateSpineEntry(storage, entryWith({ schemaVersion: (LEGACY_HANDOVER_SCHEMA_VERSION + 1) as typeof LEGACY_HANDOVER_SCHEMA_VERSION }))
    expect(!wrongSchema.ok && wrongSchema.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    const wrongDriver = await migrateSpineEntry(storage, entryWith({ driverId: 'ai.moeru.airi.vrm' }))
    expect(!wrongDriver.ok && wrongDriver.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    expect(storage.rows.size).toBe(0)
  })

  it('refuses an entry missing either identity half', async () => {
    const storage = fakeStorage()
    const missing = await migrateSpineEntry(storage, entryWith({ legacyModelId: '' }))
    expect(!missing.ok && missing.error.code).toBe(ContractFailureCode.INVALID_ENVELOPE)
  })

  it('retains and answers every unused member it will never interpret', async () => {
    const storage = fakeStorage()
    const report = await migrateSpineEntry(storage, entryWith({
      url: 'https://example.test/sakura.json',
      prompt: 'legacy prompt',
      outfits: [{ id: 'school' }],
      assets: [{ key: 'spine-audio-1', name: 'voice.wav', bytes: new Uint8Array([1]) }],
      settings: { values: { 'settings/spine/scale': 0.2, 'settings/spine/current-skin': 'Normal' } },
    }))
    expect(report.ok && report.value.retained).toBe(true)
    expect(report.ok && report.value.unused).toEqual([
      'url',
      'outfits',
      'assets',
      'prompt',
      'settings.values.settings/spine/current-skin',
      'settings.values.settings/spine/scale',
    ])
    // url + files present ⇒ no URL warning; outfits, assets and prompt each warn.
    expect(report.ok ? (report.value.warnings ?? []).length : -1).toBe(3)
    const urlOnly = await migrateSpineEntry(fakeStorage(), entryWith({ url: 'https://example.test/sakura.json', files: undefined }))
    expect(urlOnly.ok ? (urlOnly.value.warnings ?? []).some(warning => /pointed at a URL/.test(warning)) : false).toBe(true)
    const retained = await readRetainedLegacyEntry(storage, 'model_1')
    expect(retained?.url).toBe('https://example.test/sakura.json')
    expect(retained?.files?.[0]?.base64).toBeTruthy()
  })

  it('is idempotent: a repeat keeps the first write and answers the same shape', async () => {
    const storage = fakeStorage()
    const first = await migrateSpineEntry(storage, entryWith())
    const before = await readRetainedLegacyEntry(storage, 'model_1')
    const second = await migrateSpineEntry(storage, entryWith())
    const after = await readRetainedLegacyEntry(storage, 'model_1')
    expect(second.ok && second.value).toEqual(first.ok && first.value)
    expect(after?.retainedAt).toBe(before?.retainedAt)
  })

  it('refuses a different legacy origin under the same minted id', async () => {
    const storage = fakeStorage()
    await migrateSpineEntry(storage, entryWith())
    const conflict = await migrateSpineEntry(storage, entryWith({ legacyModelId: 'other-origin' }))
    expect(!conflict.ok && conflict.error.code).toBe(ContractFailureCode.MODEL_ID_CONFLICT)
  })
})

describe('unusedLegacyMembers', () => {
  it('names nothing on a minimal file handover', () => {
    expect(unusedLegacyMembers(entryWith())).toEqual([])
  })

  it('names the raw value records the legacy window-global kept', () => {
    const unused = unusedLegacyMembers(entryWith({ values: { scale: 0.2, position: { x: 1 } } }))
    expect(unused).toEqual(['values.position', 'values.scale'])
  })
})

describe('restoreSpineLegacyPayload', () => {
  it('fails when nothing was retained (no legacy identity to restore)', async () => {
    const result = await restoreSpineLegacyPayload(fakeStorage(), 'model_1')
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.ASSET_MISSING)
  })

  it('returns the retained files verbatim before an import has happened', async () => {
    const storage = fakeStorage()
    await migrateSpineEntry(storage, entryWith({ assets: [{ key: 'spine-audio-1', name: 'voice.wav', bytes: new Uint8Array([7]) }] }))
    const restored = await restoreSpineLegacyPayload(storage, 'model_1')
    expect(restored.ok).toBe(true)
    if (!restored.ok)
      return
    expect(restored.value.driverId).toBe(SPINE_DRIVER_ID)
    expect(restored.value.legacyModelId).toBe('legacy-sakura')
    expect(restored.value.files?.map(file => file.name)).toEqual(['sakura.zip'])
    expect(restored.value.assets?.[0]?.key).toBe('spine-audio-1')
  })

  it('re-emits the live row\'s archive under the legacy name once an import happened', async () => {
    const storage = fakeStorage()
    await migrateSpineEntry(storage, entryWith())
    const zip = new JSZip()
    zip.file('sakura.skel', new Uint8Array([1, 2, 3]))
    await writeModelBytes(storage, 'model_1', new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })))
    const restored = await restoreSpineLegacyPayload(storage, 'model_1')
    if (!restored.ok)
      throw new Error('restore failed')
    expect(restored.value.files).toHaveLength(1)
    expect(restored.value.files?.[0].name).toBe('legacy-sakura.zip')
    expect(restored.value.files?.[0].mimeType).toBe('application/zip')
    // The re-emitted bytes open as the archive that was imported.
    const reopened = await JSZip.loadAsync(restored.value.files?.[0].bytes as Uint8Array)
    expect(Object.keys(reopened.files)).toContain('sakura.skel')
    // The retained entry survives the restore so the model can be migrated again (contract §5.9).
    expect(await readRetainedLegacyEntry(storage, 'model_1')).toBeDefined()
  })

  it('hand-restored non-ZIP row bytes fall back to the retained copy, not to an error', async () => {
    const storage = fakeStorage()
    await migrateSpineEntry(storage, entryWith())
    await writeModelBytes(storage, 'model_1', new Uint8Array([0, 1, 2, 3]))
    const restored = await restoreSpineLegacyPayload(storage, 'model_1')
    if (!restored.ok)
      throw new Error('restore failed')
    expect(restored.value.files?.map(file => file.name)).toEqual(['sakura.zip'])
  })
})

describe('convertLegacyProfileBody', () => {
  it('maps placement and the window-global values onto the body, clamping offsets', () => {
    const body = convertLegacyProfileBody({
      placement: { x: 30.4, y: -4000, scale: 1.4 },
      values: {
        position: { x: 999 },
        currentVariant: 'school',
        currentSkin: 'Normal',
        currentAnimation: { name: 'idle' },
        animationSpeed: 2,
        idleAnimations: ['spine:idle', 'spine:stand'],
      },
    })
    expect(body).toEqual({
      offsetX: 30,
      offsetY: -2000,
      scale: 1.4,
      variant: 'school',
      skin: 'Normal',
      idle: 'idle',
      animationSpeed: 2,
      idleAnimations: ['idle', 'stand'],
    })
  })

  it('takes values.position only when placement did not carry an offset', () => {
    expect(convertLegacyProfileBody({ values: { position: { x: 12, y: -7 } } })).toEqual({ offsetX: 12, offsetY: -7 })
    expect(convertLegacyProfileBody({ placement: { x: 1, y: 0, scale: 1 }, values: { position: { x: 99 } } }).offsetX).toBe(1)
  })

  it('an empty handover is the default look, not a body of zeros', () => {
    expect(convertLegacyProfileBody({})).toEqual({})
  })
})

describe('inspectLegacyHandoverFiles', () => {
  async function makeZip() {
    const zip = new JSZip()
    zip.file('sakura/sakura.skel', new Uint8Array([0x06, 0x73, 0x61, 0x6B, 0x75, 0x72, 0x61]))
    zip.file('sakura/sakura.atlas', 'sakura.png\nbounds: 0,0,10,10\n')
    zip.file('sakura/sakura.png', new Uint8Array([1]))
    return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }))
  }

  it('prefers the ZIP file and describes its variants', async () => {
    const result = await inspectLegacyHandoverFiles([
      { name: 'readme.txt', bytes: new TextEncoder().encode('hi') },
      { name: 'sakura.zip', bytes: await makeZip() },
    ])
    expect(result.ok).toBe(true)
    if (!result.ok)
      return
    expect(result.value.file.name).toBe('sakura.zip')
    expect(result.value.inspection.variants.length).toBeGreaterThan(0)
    expect(result.value.inspection.spineVersion).toMatch(/^\d\.\d$/)
  })

  it('falls through to a loose skeleton when no archive opens', async () => {
    const skeleton = JSON.stringify({ skeleton: { spine: '4.1' }, bones: [{ name: 'root' }], animations: {} })
    const atlas = 'sakura.png\nbounds: 0,0,4,4\n'
    const result = await inspectLegacyHandoverFiles([
      { name: 'model0.json', bytes: new TextEncoder().encode('{}') },
      { name: 'sakura.json', bytes: new TextEncoder().encode(skeleton) },
      { name: 'sakura.atlas', bytes: new TextEncoder().encode(atlas) },
    ])
    expect(result.ok).toBe(true)
    if (!result.ok)
      return
    // model0.json must not be mistaken for the skeleton.
    expect(result.value.file.name).toBe('sakura.json')
    expect(result.value.inspection.spineVersion).toBe('4.1')
  })

  it('refuses a handover carrying neither form', async () => {
    const result = await inspectLegacyHandoverFiles([{ name: 'pose.vmd', bytes: new Uint8Array([1]) }])
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})

describe('list and remove', () => {
  it('lists every retained entry and removes one', async () => {
    const storage = fakeStorage()
    await migrateSpineEntry(storage, entryWith())
    await migrateSpineEntry(storage, entryWith({ modelId: 'model_2', legacyModelId: 'legacy-2' }))
    expect((await listRetainedLegacyEntries(storage)).length).toBe(2)
    await removeRetainedLegacyEntry(storage, 'model_1')
    expect((await listRetainedLegacyEntries(storage)).map(entry => entry.modelId)).toEqual(['model_2'])
  })
})
