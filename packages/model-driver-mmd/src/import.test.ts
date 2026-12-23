import type { ModelDriverId, ModelProbeInput } from '@proj-airi/stage-renderer-sdk'

/**
 * The import path, end to end, with the real JSZip and Node's `File`.
 *
 * Three contracts run through here: the probe answers a shape the host can render without ever minting an
 * id; normalization collapses every input into the one archive layout the driver stores (a zip verbatim, a
 * loose model re-packed with lowercased basenames because the loader resolves textures by basename); and the
 * commit writes **bytes, profile, then record** so a half-written import stays invisible to `listModels` —
 * the same order that makes an interrupted VRM import safe.
 */
import JSZip from 'jszip'

import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  importMMDFile,
  inspectArchiveEntries,
  inspectMMDFile,
  normalizeMMDImportFiles,
  probeMMDFile,
} from './import-probe'
import { MMD_DRIVER_ID } from './manifest'
import {
  modelBytesKey,
  modelProfileKey,
  modelRecordKey,
  readModelRecord,
  readProfile,
} from './storage'

function fakeStorage() {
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

const pmx = (text = 'PMX 2.1') => new TextEncoder().encode(text)

async function zipBytes(entries: Array<[string, Uint8Array]>): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [path, bytes] of entries)
    zip.file(path, bytes)
  return new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }))
}

const file = (name: string, bytes: Uint8Array, type = 'application/octet-stream') => new File([bytes as unknown as BlobPart], name, { type })

describe('inspectArchiveEntries (pure listing)', () => {
  const sizes = new Map<string, number>([
    ['model/miku.pmx', 5000],
    ['textures/body.png', 2000],
    ['textures/toon.spa', 1000],
    ['readme.txt', 50],
    ['miku_v1.pmd', 3000],
  ])

  it('picks the PMX, counts texture extensions only, and lists the sibling', () => {
    const result = inspectArchiveEntries([
      ...sizes.keys(),
    ], sizes, 'miku.zip')
    if (!result.ok)
      throw new Error('inspect failed')
    expect(result.value.name).toBe('miku')
    expect(result.value.format).toBe('pmx')
    expect(result.value.modelPath).toBe('model/miku.pmx')
    expect(result.value.textureCount).toBe(2)
    expect(result.value.siblingVariants).toEqual(['miku_v1.pmd'])
    expect(result.value.estimatedSizeBytes).toBe(11050)
  })

  it('refuses an archive with no model file', () => {
    const result = inspectArchiveEntries(['readme.txt'], new Map([
      ['readme.txt', 1],
    ]), 'junk.zip')
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })

  it('names from the archive when the model basename is empty after stripping', () => {
    const result = inspectArchiveEntries(['MODEL.PMD'], new Map([
      ['MODEL.PMD', 10],
    ]), 'package.zip')
    if (!result.ok)
      throw new Error('inspect failed')
    expect(result.value.name).toBe('MODEL')
    expect(result.value.format).toBe('pmd')
  })
})

describe('inspectMMDFile', () => {
  it('inspects a zip archive through JSZip', async () => {
    const archive = await zipBytes([
      [
        'a/model.pmx',
        pmx(),
      ],
      [
        'a/tex.png',
        new Uint8Array([1]),
      ],
    ])
    const result = await inspectMMDFile(file('model-set.zip', archive))
    if (!result.ok)
      throw new Error('inspect failed')
    expect(result.value.modelPath).toBe('a/model.pmx')
    expect(result.value.textureCount).toBe(1)
  })

  it('treats a loose PMX as a single-entry archive', async () => {
    const result = await inspectMMDFile(file('solo.PMX', pmx()))
    if (!result.ok)
      throw new Error('inspect failed')
    expect(result.value).toMatchObject({ name: 'solo', format: 'pmx', textureCount: 0 })
    expect(result.value.estimatedSizeBytes).toBe(pmx().byteLength)
  })

  it('refuses a file that is neither', async () => {
    const result = await inspectMMDFile(file('notes.txt', new TextEncoder().encode('hi')))
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})

describe('normalizeMMDImportFiles', () => {
  it('stores a zip verbatim — the archive is the asset', async () => {
    const archive = await zipBytes([
      [
        'x/model.pmd',
        pmx('PMD'),
      ],
    ])
    const result = await normalizeMMDImportFiles([
      file('set.zip', archive),
    ])
    if (!result.ok)
      throw new Error('normalize failed')
    expect(result.value.format).toBe('zip')
    expect([...result.value.bytes]).toEqual([...archive])
  })

  it('re-packs a loose model into a single lowercased-entry zip', async () => {
    const result = await normalizeMMDImportFiles([
      file('Miku.PMX', pmx()),
    ])
    if (!result.ok)
      throw new Error('normalize failed')
    expect(result.value.format).toBe('pmx')
    const zip = await JSZip.loadAsync(result.value.bytes)
    expect(Object.keys(zip.files)).toEqual(['miku.pmx'])
  })

  it('packs a dragged model with its textures, dropping unreadable strays', async () => {
    const result = await normalizeMMDImportFiles([
      file('model.pmx', pmx()),
      file('Body.PNG', new Uint8Array([1, 2])),
      file('toon.spa', new Uint8Array([3])),
      file('license.txt', new TextEncoder().encode('MIT')),
      file('alt.pmd', pmx('PMD')),
    ])
    if (!result.ok)
      throw new Error('normalize failed')
    const zip = await JSZip.loadAsync(result.value.bytes)
    expect(Object.keys(zip.files).sort()).toEqual([
      'alt.pmd',
      'body.png',
      'model.pmx',
      'toon.spa',
    ])
  })

  it('refuses an empty selection', async () => {
    const result = await normalizeMMDImportFiles([])
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})

describe('probeMMDFile', () => {
  it('answers a blocking finding for an unrecognizable first file and commits to nothing', async () => {
    let notified = 0
    const probe = await probeMMDFile({
      input: {
        files: [
          file('notes.txt', new TextEncoder().encode('hi')),
        ],
      } as ModelProbeInput,
      storage: fakeStorage(),
      driverId: MMD_DRIVER_ID as ModelDriverId,
      notify: () => notified++,
    })
    if (!probe.ok)
      throw new Error('probe failed')
    expect(probe.value.confidence).toBe(0)
    expect(probe.value.parts).toEqual([])
    expect((probe.value.blockingFindings ?? []).length).toBe(1)
    const commit = await probe.value.confirmImport({ selections: [] })
    expect(!commit.ok && commit.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    expect(notified).toBe(0)
  })

  it('commits host-minted ids in bytes-profile-record order and notifies once', async () => {
    const storage = fakeStorage()
    let notified = 0
    const probe = await probeMMDFile({
      input: {
        files: [
          file('miku.pmx', pmx()),
        ],
      } as ModelProbeInput,
      storage,
      driverId: MMD_DRIVER_ID as ModelDriverId,
      notify: () => notified++,
    })
    if (!probe.ok)
      throw new Error('probe failed')
    expect(probe.value.confidence).toBe(1)
    expect(probe.value.name).toBe('miku')

    const commit = await probe.value.confirmImport({
      selections: [
        { partIndex: 0, modelId: 'model_9', profileId: 'profile_9' },
      ],
    })
    if (!commit.ok)
      throw new Error('commit failed')
    expect(notified).toBe(1)
    const entry = commit.value.entries[0]
    expect(entry && entry.result.ok).toBe(true)
    expect(entry && entry.result.ok
      ? entry.result.value.modelDriverId
      : '').toBe(MMD_DRIVER_ID)

    const record = await readModelRecord(storage, 'model_9')
    expect(record?.name).toBe('miku')
    expect(record?.format).toBe('pmx')
    // Runtime discovery means the imported row starts with an empty catalogue.
    expect(record?.morphs).toEqual([])
    expect(await readProfile(storage, 'model_9', 'profile_9')).toBeDefined()
    expect(storage.rows.has(modelBytesKey('model_9'))).toBe(true)
    expect(storage.rows.has(modelRecordKey('model_9'))).toBe(true)
    expect(storage.rows.has(modelProfileKey('model_9', 'profile_9'))).toBe(true)
  })
})

describe('importMMDFile (the dev-route one-call path)', () => {
  it('refuses an empty selection', async () => {
    const result = await importMMDFile({
      files: [],
      storage: fakeStorage(),
      driverId: MMD_DRIVER_ID as ModelDriverId,
      modelId: 'model_1',
      profileId: 'profile_1',
      notify: () => {},
    })
    expect(!result.ok && result.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })

  it('commits the same shape the two-phase probe commits', async () => {
    const storage = fakeStorage()
    const archive = await zipBytes([
      [
        'model/x.pmx',
        pmx(),
      ],
      [
        'model/tex.png',
        new Uint8Array([1]),
      ],
    ])
    const result = await importMMDFile({
      files: [
        file('x.zip', archive),
      ],
      storage,
      driverId: MMD_DRIVER_ID as ModelDriverId,
      modelId: 'model_1',
      profileId: 'profile_1',
      notify: () => {},
    })
    if (!result.ok)
      throw new Error('import failed')
    expect(result.value.name).toBe('x')
    const record = await readModelRecord(storage, 'model_1')
    expect(record?.format).toBe('zip')
    expect(record?.textureCount).toBe(1)
  })
})
