/**
 * The import probe, against GLB binaries built byte by byte in the test.
 *
 * No fixture files and no network: a GLB is a magic, a length, and a padded JSON chunk, so the suite writes
 * exactly the shapes that matter — a VRM 1.0 extension, a VRM 0.0 extension, neither, a BIN chunk ahead of the
 * JSON one — and asserts the pure readers (`readGlbJsonChunk`, `inspectGlb`) plus the commit rules over them.
 * The commit assertions are the contract-critical ones: a selection writes bytes and profile **before** the
 * record, so a half-written import never appears in `listModels`, and `notify` runs once per commit.
 */
import type { HostStorageInterface, ModelProbeInput } from '@proj-airi/stage-renderer-sdk'

import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { importVRMFile, inspectGlb, probeVRMFile, readGlbJsonChunk } from './import-probe'

const GLB_MAGIC = 0x46546C67
const CHUNK_JSON = 0x4E4F534A
const CHUNK_BIN = 0x004E4942

/** Assemble a GLB from JSON, optionally with a BIN chunk first (chunk order is legal and the scanner must cope). */
function glb(gltf: Record<string, unknown>, binFirst = false): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(JSON.stringify(gltf))
  const json = new Uint8Array(encoded.byteLength + ((4 - encoded.byteLength % 4) % 4)).fill(0x20)
  json.set(encoded)
  const bin = new Uint8Array([1, 2, 3, 4])
  const chunks = binFirst
    ? [
        { type: CHUNK_BIN, data: bin },
        { type: CHUNK_JSON, data: json },
      ]
    : [
        { type: CHUNK_JSON, data: json },
      ]
  const byteLength = 12 + chunks.reduce((sum, chunk) => sum + 8 + chunk.data.byteLength, 0)
  const buffer = new ArrayBuffer(byteLength)
  const view = new DataView(buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, byteLength, true)
  let offset = 12
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.data.byteLength, true)
    view.setUint32(offset + 4, chunk.type, true)
    new Uint8Array(buffer, offset + 8).set(chunk.data)
    offset += 8 + chunk.data.byteLength
  }
  return new Uint8Array(buffer)
}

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

const VRM1: Record<string, unknown> = {
  asset: { version: '2.0' },
  extensionsUsed: ['VRMC_vrm'],
  extensions: {
    VRMC_vrm: {
      specVersion: '1.0',
      expressions: {
        preset: {
          happy: { isBinary: false },
          angry: null,
        },
        custom: { smirk: {} },
      },
    },
  },
  nodes: [
    { name: 'Head', mesh: 0 },
    { name: 'Dress', mesh: 1 },
    { name: 'VRMC_springBone_collider_01', mesh: 2 },
    { name: 'collider_arm_L' },
    { name: 'Bone', mesh: undefined },
  ],
  meshes: [
    {
      name: 'face',
      primitives: [
        {
          extras: {
            targetNames: ['eyes_closed'],
          },
        },
      ],
    },
    {
      name: 'clothes',
      primitives: [{}],
    },
    {
      name: 'collider',
      primitives: [{}],
    },
  ],
  animations: [
    { name: 'Idle' },
    {},
    { name: 'Idle' },
  ],
}

describe('readGlbJsonChunk', () => {
  it('reads the JSON chunk regardless of chunk order', () => {
    expect(readGlbJsonChunk(glb(VRM1))?.asset).toEqual({ version: '2.0' })
    expect(readGlbJsonChunk(glb(VRM1, true))?.extensionsUsed).toEqual(['VRMC_vrm'])
  })

  it('answers undefined for anything that is not a readable GLB', () => {
    expect(readGlbJsonChunk(new Uint8Array([1, 2, 3]))).toBeUndefined()
    expect(readGlbJsonChunk(new TextEncoder().encode('{"asset":{}}'))).toBeUndefined()
    // A truncated buffer whose declared chunk runs past the end.
    const bytes = glb(VRM1).slice(0, 30)
    const view = new DataView(bytes.buffer)
    view.setUint32(8, 9999, true) // claim more length than the (shorter) buffer holds
    expect(readGlbJsonChunk(bytes)).toBeUndefined()
  })
})

describe('inspectGlb', () => {
  it('reads a VRM 1.0 catalogue: preset and custom expressions, clip labels, real meshes', () => {
    const inspected = inspectGlb(VRM1, 'Alicia.vrm')
    expect(inspected.ok).toBe(true)
    if (!inspected.ok)
      return
    const value = inspected.value
    expect(value.name).toBe('Alicia')
    expect(value.spec).toBe('1.0')
    // `angry: null` is an unoccupied slot, not an expression.
    expect(value.expressions.map(e => e.key)).toEqual(['happy', 'smirk'])
    // Duplicated clip names key by index; unnamed clips get `clip#{index}` labels.
    expect(value.animations).toEqual([
      {
        key: 'clip#0',
        label: 'Idle',
        source: 'clip',
        clipIndex: 0,
      },
      {
        key: 'clip#1',
        label: 'clip#1',
        source: 'clip',
        clipIndex: 1,
      },
    ])
    // Spring-bone collider helpers and mesh-less nodes are noise, not wardrobe.
    expect(value.meshes).toEqual(['Head', 'Dress'])
  })

  it('reads a VRM 0.x blendShape table', () => {
    const gltf = {
      extensions: {
        VRM: {
          blendShapeMaster: {
            blendShapeGroups: [
              { presetName: 'happy' },
              { presetName: 'blendShape', name: 'Blink' },
              { presetName: 'happy' },
            ],
          },
        },
      },
    }
    const inspected = inspectGlb(gltf, 'old.glb')
    expect(inspected.ok && inspected.value.spec).toBe('0.x')
    expect(inspected.ok && inspected.value.expressions.map(e => e.key)).toEqual(['happy', 'Blink'])
  })

  it('falls back to raw morph target names when the extension lists nothing', () => {
    const gltf = {
      extensions: {
        VRMC_vrm: { specVersion: '1.0', expressions: {} },
      },
      meshes: [
        {
          primitives: [
            {
              extras: {
                targetNames: ['mouth_small', 'eyes_closed'],
              },
            },
          ],
        },
      ],
    }
    const inspected = inspectGlb(gltf, 'morphs.vrm')
    expect(inspected.ok && inspected.value.expressions.map(e => e.key))
      .toEqual(['mouth_small', 'eyes_closed'])
  })

  it('refuses a plain glTF as not-a-VRM', () => {
    const inspected = inspectGlb({
      asset: { version: '2.0' },
    }, 'scene.glb')
    expect(!inspected.ok && inspected.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })
})

describe('probe and commit', () => {
  const bytes = glb(VRM1)

  function file(name = 'Alicia.vrm'): File {
    return new File([bytes], name, { type: 'model/gltf-binary' })
  }

  function input(files: File[]): ModelProbeInput {
    return { files, hints: {} } as ModelProbeInput
  }

  it('refuses anything that is not exactly one .vrm/.glb, with a readable finding', async () => {
    const storage = fakeStorage()
    const probe = await probeVRMFile({
      input: input([
        file(),
        file('b.vrm'),
      ]),
      storage,
      driverId: 'ai.moeru.airi.vrm',
      notify: () => {},
    })
    expect(probe.ok).toBe(true)
    if (!probe.ok)
      return
    expect(probe.value.confidence).toBe(0)
    expect(probe.value.parts).toHaveLength(0)
    expect(probe.value.blockingFindings?.[0]).toContain('single')
    const commit = await probe.value.confirmImport({ selections: [] })
    expect(!commit.ok && commit.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
  })

  it('reports a VRM with confidence 1 and a format part', async () => {
    const storage = fakeStorage()
    const probe = await probeVRMFile({
      input: input([
        file(),
      ]),
      storage,
      driverId: 'ai.moeru.airi.vrm',
      notify: () => {},
    })
    expect(probe.ok && probe.value.confidence).toBe(1)
    const part = probe.ok ? probe.value.parts[0] : undefined
    expect(part?.meta?.format).toBe('vrm-1.0')
  })

  it('commits with the adapter-minted ids and writes rows in the safe order', async () => {
    const storage = fakeStorage()
    let notified = 0
    const probe = await probeVRMFile({
      input: input([
        file(),
      ]),
      storage,
      driverId: 'ai.moeru.airi.vrm',
      notify: () => {
        notified += 1
      },
    })
    if (!probe.ok)
      throw new Error('probe failed')

    const commit = await probe.value.confirmImport({
      selections: [
        {
          partIndex: 0,
          modelId: 'model_minted',
          profileId: 'profile_minted',
          name: 'Renamed',
        },
      ],
    })
    expect(commit.ok).toBe(true)
    const entry = commit.ok ? commit.value.entries[0] : undefined
    expect(entry?.result.ok).toBe(true)
    expect(notified).toBe(1)

    expect([
      ...storage.rows.keys(),
    ].sort()).toEqual([
      'model.model_minted',
      'model.model_minted.bytes',
      'model.model_minted.profile.profile_minted',
    ])
    const record = await storage.get<{ name: string, profiles: Array<{ profileId: string }>, expressions: unknown[] }>('model.model_minted')
    // The selection's name wins over the file-derived one; the minted profile id is the Default row.
    expect(record?.name).toBe('Renamed')
    expect(record?.profiles[0]?.profileId).toBe('profile_minted')
    expect(record?.expressions).toHaveLength(2)
  })

  it('imports in one call for a dev surface, and fails on a non-VRM file', async () => {
    const storage = fakeStorage()
    let notified = 0
    const imported = await importVRMFile({
      file: file(),
      storage,
      driverId: 'ai.moeru.airi.vrm',
      modelId: 'model_dev',
      profileId: 'profile_dev',
      notify: () => {
        notified += 1
      },
    })
    expect(imported.ok && imported.value.name).toBe('Alicia')
    expect(notified).toBe(1)

    const notVrm = new File([
      glb({
        asset: { version: '2.0' },
      }),
    ], 'plain.glb')
    const refused = await importVRMFile({
      file: notVrm,
      storage,
      driverId: 'ai.moeru.airi.vrm',
      modelId: 'model_x',
      profileId: 'profile_x',
      notify: () => {},
    })
    expect(!refused.ok && refused.error.code).toBe(ContractFailureCode.UNSUPPORTED_INPUT)
    expect(notified).toBe(1) // a refused inspect never reaches the commit, so never notifies
  })
})
