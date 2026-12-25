/**
 * Reading a VRM `.vrm`/`.glb` without rendering it.
 *
 * This is the whole of `probe`'s format work: the driver reports what it found (expressions, animation names,
 * toggleable meshes) and hands back the commit callback. Nothing here imports Three — the model is parsed for
 * real only when a mount loads it — and the byte-level glTF chunk read is a pure function so the vocabulary the
 * prompt and the ACT tokens will name is testable in plain Node.
 *
 * The chunk walk follows the removed legacy host scanner's `format === 'vrm'` branch, with two driver-side
 * differences: it also reads the VRM 0.x **presets** (which
 * `@pixiv/three-vrm` registers on every model even when the file names no custom groups), and it lists
 * animations and mesh names, which the legacy scan never needed because its capability lists came from a live
 * `window.vrm`. There is no host-side model catalog now; this driver owns the vocabulary.
 */
import type { ContractResult, HostStorageInterface, ModelConfirmOptions, ModelDriverId, ModelId, ModelImportCommit, ModelImportCommitEntry, ModelImportSelection, ModelProbeInput, ModelProbeResult } from '@proj-airi/stage-renderer-sdk'

import type { StoredVRM, StoredVRMAnimation, StoredVRMExpression } from './storage'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'

import { writeModelBytes, writeModelRecord, writeProfile } from './storage'

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

const GLB_MAGIC = 0x46546C67 // 'glTF'
const CHUNK_JSON = 0x4E4F534A // 'JSON'

interface VRM0Extension {
  blendShapeMaster?: {
    blendShapeGroups?: Array<{
      name?: unknown
      presetName?: unknown
    }>
  }
}

interface VRM1Extension {
  expressions?: {
    preset?: Record<string, unknown>
    custom?: Record<string, unknown>
  }
}

interface GltfAnimationJson {
  name?: unknown
}

/** Spring-bone helper nodes are geometry-noise, never wardrobe. */
const isHelperNode = (name: string) => name.startsWith('VRMC_springBone_collider') || name.startsWith('collider') || name.startsWith('characterCollider')

export interface VRMArchiveInspection {
  name: string
  /** `0.x` or `1.0`, from which extension the file carries. Advisory; the loader plugin handles both. */
  spec: '0.x' | '1.0'
  expressions: StoredVRMExpression[]
  animations: StoredVRMAnimation[]
  /** Mesh-bearing node names the appearance panel can toggle. */
  meshes: string[]
}

/**
 * The first glTF JSON chunk of a GLB buffer, or `undefined` when the bytes are not a GLB.
 *
 * Written against the spec's fixed header (magic, version, total length, then length/type/data chunks) exactly as
 * the legacy scanner does; a truncated or reordered file answers `undefined` and the caller turns that into a
 * readable refusal.
 */
export function readGlbJsonChunk(bytes: Uint8Array): Record<string, unknown> | undefined {
  if (bytes.byteLength < 12)
    return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC)
    return undefined
  const totalLength = view.getUint32(8, true)
  const end = Math.min(totalLength, bytes.byteLength)
  let offset = 12
  while (offset + 8 <= end) {
    const chunkLength = view.getUint32(offset, true)
    const chunkType = view.getUint32(offset + 4, true)
    const dataStart = offset + 8
    if (dataStart + chunkLength > end)
      return undefined
    if (chunkType === CHUNK_JSON) {
      const text = new TextDecoder().decode(bytes.subarray(dataStart, dataStart + chunkLength))
      try {
        return JSON.parse(text) as Record<string, unknown>
      }
      catch {
        return undefined
      }
    }
    offset = dataStart + chunkLength
  }
  return undefined
}

/**
 * Inspect the parsed glTF JSON for everything this driver names.
 *
 * Pure over the chunk, so both the probe and its tests feed the same function; `bytes` only supplies the default
 * name and the declared size, as the caller does.
 */
export function inspectGlb(gltf: Record<string, unknown>, fileName: string): ContractResult<VRMArchiveInspection> {
  const extensions = (gltf.extensions ?? {}) as Record<string, unknown>
  const vrm0 = extensions.VRM as VRM0Extension | undefined
  const vrm1 = extensions.VRMC_vrm as VRM1Extension | undefined
  if (!vrm0 && !vrm1)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'This .glb is not a VRM model (no `VRM` or `VRMC_vrm` extension); import VRM 0.x or 1.0 files')

  const expressions: StoredVRMExpression[] = []
  const pushExpression = (key: string, label?: string) => {
    if (key.length === 0 || expressions.some(item => item.key === key))
      return
    expressions.push({ key, label: label ?? key })
  }

  // VRM 0.x: custom groups carry names; the master's preset table names the standard face.
  const blendShapeGroups = vrm0?.blendShapeMaster?.blendShapeGroups
  if (Array.isArray(blendShapeGroups)) {
    for (const group of blendShapeGroups) {
      if (typeof group?.presetName === 'string' && group.presetName !== 'blendShape')
        pushExpression(group.presetName)
      if (typeof group?.name === 'string')
        pushExpression(group.name)
    }
  }

  // VRM 1.0: `expressions.preset` is an object of named slots, `expressions.custom` a map.
  const vrm1Expressions = vrm1?.expressions
  if (vrm1Expressions && typeof vrm1Expressions === 'object') {
    for (const preset of Object.keys(vrm1Expressions.preset ?? {})) {
      if (vrm1Expressions.preset?.[preset])
        pushExpression(preset)
    }
    for (const custom of Object.keys(vrm1Expressions.custom ?? {}))
      pushExpression(custom)
  }

  // Fallback: raw morph target names, for files whose expressions live only on the meshes (the legacy scanner's
  // third step — some rigged models declare no extension list but every morph the author painted).
  if (expressions.length === 0 && Array.isArray(gltf.meshes)) {
    for (const mesh of gltf.meshes) {
      for (const primitive of mesh?.primitives ?? []) {
        const targetNames = primitive?.extras?.targetNames
        if (Array.isArray(targetNames)) {
          for (const name of targetNames) {
            if (typeof name === 'string')
              pushExpression(name)
          }
        }
      }
      const meshTargetNames = mesh?.extras?.targetNames
      if (Array.isArray(meshTargetNames)) {
        for (const name of meshTargetNames) {
          if (typeof name === 'string')
            pushExpression(name)
        }
      }
    }
  }

  const animations: StoredVRMAnimation[] = []
  if (Array.isArray(gltf.animations)) {
    gltf.animations.forEach((animation: unknown, index: number) => {
      const name = (animation as GltfAnimationJson | null | undefined)?.name
      const label = typeof name === 'string' && name.length > 0
        ? name
        : `clip#${index}`
      if (animations.some(item => item.label === label))
        return
      animations.push({
        key: `clip#${index}`,
        label,
        source: 'clip',
        clipIndex: index,
      })
    })
  }

  const meshes: string[] = []
  if (Array.isArray(gltf.nodes)) {
    for (const node of gltf.nodes) {
      if (typeof node?.name !== 'string' || node.name.length === 0)
        continue
      if (node.mesh === undefined || isHelperNode(node.name))
        continue
      if (!meshes.includes(node.name))
        meshes.push(node.name)
    }
  }

  return ok({
    name: fileName.replace(/\.(vrm|glb)$/i, ''),
    spec: vrm1 ? '1.0' : '0.x',
    expressions,
    animations,
    meshes,
  })
}

export interface VRMProbeOptions {
  input: ModelProbeInput
  storage: HostStorageInterface
  driverId: ModelDriverId
  /** Called after a committed import, so the manager can be told to pull rows again. */
  notify: () => void
}

/**
 * `ModelProvider.probe` for this driver.
 *
 * The input is one model file. A selection carries the adapter-minted ids; the driver never invents one, and
 * each selected entry settles independently (C21).
 */
export async function probeVRMFile(options: VRMProbeOptions): Promise<ContractResult<ModelProbeResult>> {
  const file = options.input.files.length === 1
    ? options.input.files[0]
    : undefined
  if (!file || !/\.(?:vrm|glb)$/i.test(file.name)) {
    return ok({
      confidence: 0,
      parts: [],
      blockingFindings: ['VRM import expects a single `.vrm` or `.glb` file'],
      // Required by the shape even though `parts` is empty and there is nothing to select: a probe that cannot
      // read an input still answers with the commit callback, and the commit refuses with the same finding.
      confirmImport: () => Promise.resolve<ContractResult<ModelImportCommit>>(fail(ContractFailureCode.UNSUPPORTED_INPUT, 'VRM import expects a single `.vrm` or `.glb` file')),
    })
  }

  const inspected = await inspectVRMArchiveFile(file)
  if (!inspected.ok)
    return inspected

  const inspection = inspected.value
  const commit = (confirm: ModelConfirmOptions): Promise<ContractResult<ModelImportCommit>> =>
    commitVRMImport({
      file,
      inspection,
      storage: options.storage,
      driverId: options.driverId,
      selections: confirm.selections,
      notify: options.notify,
    })

  return ok({
    confidence: 1,
    name: inspection.name,
    parts: [
      {
        partIndex: 0,
        name: inspection.name,
        meta: { format: `vrm-${inspection.spec}`, sizeBytes: file.size },
      },
    ],
    confirmImport: commit,
  })
}

async function inspectVRMArchiveFile(file: File): Promise<ContractResult<VRMArchiveInspection>> {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Could not read the file: ${errorMessageFrom(error) ?? (String(error))}`)
  }
  const gltf = readGlbJsonChunk(bytes)
  if (!gltf)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'Not a readable GLB binary (a `.vrm` is a GLB with the VRM extension)')
  return inspectGlb(gltf, file.name)
}

interface CommitOptions {
  file: File
  inspection: VRMArchiveInspection
  storage: HostStorageInterface
  driverId: ModelDriverId
  selections: ModelImportSelection[]
  notify: () => void
}

async function commitVRMImport(options: CommitOptions): Promise<ContractResult<ModelImportCommit>> {
  const { file, inspection, storage, driverId, selections, notify } = options
  const bytes = new Uint8Array(await file.arrayBuffer())
  const entries: ModelImportCommitEntry[] = []

  for (const selection of selections) {
    try {
      const record: StoredVRM = {
        modelId: selection.modelId,
        name: selection.name ?? inspection.name,
        importedAt: Date.now(),
        byteSize: file.size,
        profiles: [
          { profileId: selection.profileId, name: 'Default' },
        ],
        expressions: inspection.expressions,
        animations: inspection.animations,
        meshes: inspection.meshes,
      }
      // Write the record last: a half-written import that never appears in `listModels` is the safe failure.
      await writeModelBytes(storage, selection.modelId, bytes)
      await writeProfile(storage, selection.modelId, {
        profileId: selection.profileId,
        name: 'Default',
        body: {},
      })
      await writeModelRecord(storage, record)

      entries.push({
        selection,
        result: ok({
          modelDriverId: driverId,
          modelId: selection.modelId,
          name: record.name,
          importedAt: record.importedAt,
          byteSize: record.byteSize,
          meta: { spec: inspection.spec },
        }),
      })
    }
    catch (error) {
      entries.push({
        selection,
        result: fail(ContractFailureCode.INTERNAL, `Could not store the VRM model: ${errorMessageFrom(error) ?? (String(error))}`),
      })
    }
  }

  notify()
  return ok({ entries })
}

/**
 * The one-call import a driver surface (today: the dev route) uses.
 *
 * Mints nothing: the caller passes ids the host minted, exactly as the two-phase import does, so this helper is
 * convenience over the same commit path rather than a second import implementation.
 */
export async function importVRMFile(options: {
  file: File
  storage: HostStorageInterface
  driverId: ModelDriverId
  modelId: ModelId
  profileId: string
  notify: () => void
}): Promise<ContractResult<{ name: string }>> {
  const inspected = await inspectVRMArchiveFile(options.file)
  if (!inspected.ok)
    return inspected

  const commit = await commitVRMImport({
    file: options.file,
    inspection: inspected.value,
    storage: options.storage,
    driverId: options.driverId,
    selections: [
      {
        partIndex: 0,
        modelId: options.modelId,
        profileId: options.profileId,
        name: inspected.value.name,
      },
    ],
    notify: options.notify,
  })
  if (!commit.ok)
    return commit

  const entry = commit.value.entries[0]
  if (!entry || !entry.result.ok)
    return entry?.result ?? fail(ContractFailureCode.INTERNAL, 'The import committed no entry')

  return ok({ name: inspected.value.name })
}
