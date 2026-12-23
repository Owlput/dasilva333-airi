import type { HostStorageInterface, ModelProbeInput } from '@proj-airi/stage-renderer-sdk'

/**
 * The import path: listing → probe → commit, and the loose-file re-pack.
 *
 * The suite runs the real JSZip in Node — the re-pack and the archive reads are exactly the parts a mock
 * would lie about. The load-bearing assertions: a ZIP is stored verbatim, a loose set re-packs under
 * **case-preserved** basenames (atlas page lines are matched case-sensitively, so lowercasing here is how
 * textures used to go missing), the probe answers ONE part with the variants riding the record, an
 * unrecognizable input still answers with a commit callback that refuses, and a commit writes bytes+profile
 * before the record so a half-import stays invisible.
 */
import JSZip from 'jszip'

import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  importSpineFile,
  inspectSpineArchiveBytes,
  inspectSpineFile,
  inspectSpineListing,
  isZipBytes,
  normalizeSpineImportFiles,
  probeSpineFile,
  spineVersionOfSkeleton,
} from './import-probe'
import { SPINE_DRIVER_ID } from './manifest'
import { listModelRecords, readModelBytes, readModelRecord, readProfile } from './storage'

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

const ATLAS = 'Body.png\nsize: 512,512\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\nhead\n  rotate: false\n  bounds: 0,0,64,64\n'

async function makeArchive(entries: Record<string, string | Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(entries))
    zip.file(name, content)
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }))
}

const SKELETON_JSON = JSON.stringify({
  skeleton: { spine: '4.1' },
  bones: [
    { name: 'root' },
  ],
  animations: {
    idle: { bones: [] },
  },
})

describe('inspectSpineListing', () => {
  it('refuses an archive without an atlas in the legacy words', () => {
    const result = inspectSpineListing(['a/body.skel'], {}, new Map(), 'x.zip')
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    expect(!result.ok && /needs a `.zip`/.test(result.error.message)).toBe(true)
  })

  it('refuses atlases with no skeleton to pair', () => {
    const result = inspectSpineListing(['a/body.atlas'], { 'a/body.atlas': ATLAS }, new Map(), 'x.zip')
    expect(!result.ok && /No skeleton/.test(!result.ok
      ? result.error.message
      : '')).toBe(true)
  })

  it('names variants after their folders and counts the primary\'s pages', () => {
    const sizes = new Map([
      ['a/Body.png', 100],
      ['a/body.skel', 50],
      ['a/body.atlas', 30],
      ['b/skin.json', 20],
      ['b/skin.atlas', 10],
      ['b/skin.png', 5],
    ])
    const result = inspectSpineListing(
      [
        ...sizes.keys(),
      ],
      { 'a/body.atlas': ATLAS, 'b/skin.atlas': 'skin.png\n' },
      sizes,
      'pack.zip',
    )
    expect(result.ok).toBe(true)
    if (!result.ok)
      return
    expect(result.value.name).toBe('body')
    expect(result.value.variants.map(variant => variant.name)).toEqual(['a', 'b'])
    expect(result.value.textureCount).toBe(1)
    expect(result.value.estimatedSizeBytes).toBe(215)
  })

  it('warns about missing pages and orphan atlases without refusing', () => {
    const result = inspectSpineListing(
      ['a/body.skel', 'a/body.atlas', 'orphan.atlas'],
      { 'a/body.atlas': ATLAS, 'orphan.atlas': 'gone.png\n' },
      new Map([
        ['a/body.skel', 1],
      ]),
      'x.zip',
    )
    expect(result.ok && result.value.warnings.length).toBe(2)
  })
})

describe('spineVersionOfSkeleton', () => {
  it('reads JSON skeletons and defaults when the bytes say nothing', () => {
    expect(spineVersionOfSkeleton(SKELETON_JSON, 'json')).toBe('4.1')
    expect(spineVersionOfSkeleton(new Uint8Array([1, 2, 3]), 'binary')).toBe('4.2')
    expect(spineVersionOfSkeleton('not json at all', 'json')).toBe('4.2')
  })
})

describe('isZipBytes', () => {
  it('accepts the local header and empty-archive signatures only', () => {
    expect(isZipBytes(new Uint8Array([0x50, 0x4B, 0x03, 0x04]))).toBe(true)
    expect(isZipBytes(new Uint8Array([0x50, 0x4B, 0x05, 0x06]))).toBe(true)
    expect(isZipBytes(new Uint8Array([0x50, 0x4B, 0x06, 0x07]))).toBe(false)
    expect(isZipBytes(new Uint8Array([0x50, 0x4B]))).toBe(false)
  })
})

describe('inspectSpineFile and inspectSpineArchiveBytes', () => {
  it('inspects a real archive end to end, reading the version from the skeleton bytes', async () => {
    const bytes = await makeArchive({
      'a/body.json': SKELETON_JSON,
      'a/body.atlas': ATLAS,
      'a/Body.png': new Uint8Array([1, 2]),
    })
    const inspected = await inspectSpineArchiveBytes(bytes, 'pack.zip')
    expect(inspected.ok).toBe(true)
    if (!inspected.ok)
      return
    expect(inspected.value.spineVersion).toBe('4.1')
    expect(inspected.value.variants[0].name).toBe('a')
    // The atlas page says `Body.png`; the same-case page exists, so it resolves.
    expect(inspected.value.variants[0].layout.texturePaths).toEqual(['a/Body.png'])
  })

  it('reads model0 off a binary archive', async () => {
    const bytes = await makeArchive({
      's.skel': new Uint8Array([9, 9, 9]),
      's.atlas': 's.png\n',
      's.png': new Uint8Array([1]),
      'model0.json': JSON.stringify({
        version: 1,
        options: { scale_factor: 2.5 },
        hit_areas: [
          { name: 'head' },
        ],
        motions: { idle: {}, wave: {} },
        unused_field: 1,
      }),
    })
    const inspected = await inspectSpineArchiveBytes(bytes, 'm.zip')
    expect(inspected.ok && inspected.value.model0).toMatchObject({
      scaleFactor: 2.5,
      hitAreaNames: ['head'],
      motionKeys: ['idle', 'wave'],
    })
  })

  it('probes a loose skeleton as a one-variant archive with a warning', async () => {
    const file = new File([new TextEncoder().encode(SKELETON_JSON).buffer as ArrayBuffer], 'body.json')
    const inspected = await inspectSpineFile(file)
    expect(inspected.ok).toBe(true)
    if (!inspected.ok)
      return
    expect(inspected.value.variants).toHaveLength(1)
    expect(inspected.value.warnings[0]).toContain('Loose skeleton')
    expect(inspected.value.spineVersion).toBe('4.1')
  })

  it('refuses a file that is neither archive nor skeleton', async () => {
    const result = await inspectSpineFile(new File([
      new Uint8Array([1]),
    ], 'pose.vmd'))
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})

describe('normalizeSpineImportFiles', () => {
  it('stores a ZIP verbatim — the archive is the asset', async () => {
    const bytes = await makeArchive({ 'a/body.json': SKELETON_JSON, 'a/body.atlas': ATLAS })
    const normalized = await normalizeSpineImportFiles([
      new File([bytes], 'pack.zip'),
    ])
    expect(normalized.ok).toBe(true)
    if (!normalized.ok)
      return
    expect([...normalized.value.bytes]).toEqual([...bytes])
    expect(normalized.value.inspection.spineVersion).toBe('4.1')
  })

  it('re-packs loose files case-preserving so atlas page lines still match', async () => {
    const normalized = await normalizeSpineImportFiles([
      new File([
        new TextEncoder().encode(SKELETON_JSON),
      ], 'char/body.json'),
      new File([
        new TextEncoder().encode(ATLAS),
      ], 'char/body.atlas'),
      new File([
        new Uint8Array([1, 2, 3]),
      ], 'char/Body.png'),
    ])
    expect(normalized.ok).toBe(true)
    if (!normalized.ok)
      return
    const reopened = await JSZip.loadAsync(normalized.value.bytes)
    expect(Object.keys(reopened.files).sort()).toEqual(['Body.png', 'body.atlas', 'body.json'])
    expect(normalized.value.inspection.variants[0].layout.texturePaths).toEqual(['Body.png'])
    // The version is re-read from the contents, not trusted from the probe's first file.
    expect(normalized.value.inspection.spineVersion).toBe('4.1')
  })

  it('refuses a first file that carries nothing importable', async () => {
    const result = await normalizeSpineImportFiles([])
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})

describe('probeSpineFile', () => {
  it('answers an unrecognizable input with a blocking finding and a refusing commit', async () => {
    const input = {
      files: [
        new File([
          new Uint8Array([1, 2]),
        ], 'notes.txt', { type: 'text/plain' }),
      ],
    } as ModelProbeInput
    const probed = await probeSpineFile({
      input,
      storage: fakeStorage(),
      driverId: SPINE_DRIVER_ID,
      notify: () => {},
    })
    expect(probed.ok).toBe(true)
    if (!probed.ok)
      return
    expect(probed.value.confidence).toBe(0)
    expect((probed.value.blockingFindings ?? []).length).toBeGreaterThan(0)
    const committed = await probed.value.confirmImport({
      selections: [
        { partIndex: 0, modelId: 'm', profileId: 'p' },
      ],
    })
    expect(!committed.ok && committed.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })

  it('answers ONE part for an archive and commits the whole record on confirm', async () => {
    const bytes = await makeArchive({
      'a/body.json': SKELETON_JSON,
      'a/body.atlas': ATLAS,
      'a/Body.png': new Uint8Array([1]),
    })
    const storage = fakeStorage()
    let notified = 0
    const input = {
      files: [
        new File([bytes], 'pack.zip', { type: 'application/zip' }),
      ],
    } as ModelProbeInput
    const probed = await probeSpineFile({
      input,
      storage,
      driverId: SPINE_DRIVER_ID,
      notify: () => notified++,
    })
    expect(probed.ok).toBe(true)
    if (!probed.ok)
      return
    expect(probed.value.parts).toHaveLength(1)
    expect(probed.value.parts[0].meta).toMatchObject({ spineVersion: '4.1', variantCount: 1, textureCount: 1 })

    const committed = await probed.value.confirmImport({
      selections: [
        {
          partIndex: 0,
          modelId: 'model_1',
          profileId: 'profile_1',
          name: 'Renamed',
        },
      ],
    })
    expect(committed.ok && committed.value.entries[0].result.ok).toBe(true)
    expect(notified).toBe(1)
    const record = await readModelRecord(storage, 'model_1')
    expect(record).toMatchObject({ name: 'Renamed', spineVersion: '4.1' })
    // Runtime discovery: the catalogue is empty until a mount writes it back.
    expect(record?.animations).toEqual([])
    // The stored bytes are the archive itself, and the default profile exists.
    expect([
      ...(await readModelBytes(storage, 'model_1')) ?? [],
    ]).toEqual([...bytes])
    expect(await readProfile(storage, 'model_1', 'profile_1')).toBeDefined()
  })
})

describe('importSpineFile (one call)', () => {
  it('commits and lists exactly one model', async () => {
    const bytes = await makeArchive({ 'a/body.json': SKELETON_JSON, 'a/body.atlas': ATLAS })
    const storage = fakeStorage()
    let notified = 0
    const result = await importSpineFile({
      files: [
        new File([bytes], 'pack.zip', { type: 'application/zip' }),
      ],
      storage,
      driverId: SPINE_DRIVER_ID,
      modelId: 'model_9',
      profileId: 'profile_9',
      notify: () => notified++,
    })
    expect(result.ok && result.value.name).toBe('body')
    expect(notified).toBe(1)
    expect((await listModelRecords(storage)).map(record => record.modelId)).toEqual(['model_9'])
  })

  it('refuses when the first file is not a Spine input', async () => {
    const result = await importSpineFile({
      files: [
        new File([
          new Uint8Array([1]),
        ], 'x.vmd'),
      ],
      storage: fakeStorage(),
      driverId: SPINE_DRIVER_ID,
      modelId: 'm',
      profileId: 'p',
      notify: () => {},
    })
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})
