import type { ContractResult, HostStorageInterface, ModelConfirmOptions, ModelDriverId, ModelId, ModelImportCommit, ModelImportCommitEntry, ModelImportSelection, ModelProbeInput, ModelProbeResult } from '@proj-airi/stage-renderer-sdk'

import type { MMDStoredFormat, StoredMMD } from './storage'

/**
 * Reading an MMD package without rendering it.
 *
 * This is the whole of `probe`'s format work: the driver lists the archive, names the model file it would use,
 * counts textures and reports the **uncompressed** size (plan §6.2 — the footprint the storage gate must see is
 * what the archive expands to, not the ZIP's compressed length). Nothing here imports Three, Ammo or a canvas;
 * JSZip is pure JS and runs in Node, which is what makes the probe testable without a browser — unlike the
 * legacy host's own scan, which needed the live scene's morph list and truncated it at 30 entries.
 *
 * The listing rules mirror the legacy extractor (`packages/stage-ui-mmd/src/utils/mmd-zip-extractor.ts`):
 * prefer `.pmx` over `.pmd`, shallowest path wins, texture extensions fixed, names lowercased for resolution.
 * The driver adds one difference that is the point of the rewrite: **the archive is the asset**. A loose
 * model+textures set is re-packed into a single ZIP at commit, so the legacy `{id}-textures` companion — the key
 * every consumer had to remember to exclude (docs/data-catalog.md) — never exists here.
 */
import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'

import { basenameOf, extensionOf, isZipBytes, MMD_TEXTURE_EXTENSIONS, modelFormatOf, pickModelPath } from './mmd/paths'
import { writeModelBytes, writeModelRecord, writeProfile } from './storage'

// The format rules live in mmd/paths (shared with the view); re-exported so probe consumers — and its test
// suite — keep one entry point.
export { isZipBytes, MMD_TEXTURE_EXTENSIONS, modelFormatOf, pickModelPath }

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

export interface MMDArchiveInspection {
  /** Model basename without extension. */
  name: string
  /** In-archive path of the chosen model file; for loose inputs this is just its name. */
  modelPath: string
  format: 'pmx' | 'pmd'
  textureCount: number
  /** Other PMX/PMD files in the same archive — recorded, not selectable (plan §6.2: one part wins). */
  siblingVariants: string[]
  /** Sum of uncompressed entry sizes; the migration/storage gate compares against this (plan §6.2). */
  estimatedSizeBytes: number
}

/**
 * Inspect an archive's entries — pure over the listing so the probe and its tests feed the same function.
 *
 * `uncompressedSize` is read from the entry's header data (JSZip keeps it as `_data.uncompressedSize` after
 * `loadAsync`, filled from the central directory); entries without it fall back to their compressed length,
 * which under-announces rather than throwing the gate away.
 */
export function inspectArchiveEntries(paths: string[], sizes: Map<string, number>, archiveName: string): ContractResult<MMDArchiveInspection> {
  const picked = pickModelPath(paths.map(path => path.replace(/\\/g, '/')))
  if (!picked)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'No `.pmx` or `.pmd` model file found; import an MMD ZIP archive, or a PMX/PMD with its textures')

  let textureCount = 0
  let estimatedSizeBytes = 0
  for (const path of paths) {
    const size = sizes.get(path) ?? 0
    estimatedSizeBytes += size
    const normalized = path.replace(/\\/g, '/')
    if (normalized === picked.modelPath || modelFormatOf(normalized) !== undefined)
      continue
    if (MMD_TEXTURE_EXTENSIONS.includes(extensionOf(normalized) as typeof MMD_TEXTURE_EXTENSIONS[number]))
      textureCount += 1
  }

  return ok({
    name: basenameOf(picked.modelPath).replace(/\.(pmx|pmd)$/i, '') || basenameOf(archiveName).replace(/\.zip$/i, ''),
    modelPath: picked.modelPath,
    format: picked.format,
    textureCount,
    siblingVariants: picked.siblings,
    estimatedSizeBytes,
  })
}

/** Inspect one file: a ZIP archive, or a bare PMX/PMD (which becomes a single-entry archive at commit). */
export async function inspectMMDFile(file: File): Promise<ContractResult<MMDArchiveInspection>> {
  let bytes: Uint8Array
  try {
    // NOTICE: convert to ArrayBuffer before handing the bytes to JSZip — jszip's Blob support goes through
    // FileReader, which Node (where these suites run) does not have. file.arrayBuffer() exists in both.
    bytes = new Uint8Array(await file.arrayBuffer())
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Could not read the file: ${errorMessageFrom(error) ?? (String(error))}`)
  }

  if (isZipBytes(bytes) || /\.zip$/i.test(file.name)) {
    let zip: JSZip
    try {
      zip = await JSZip.loadAsync(bytes, {
        // The legacy extractor's name-decoding rule, verbatim: UTF-8 first, Shift-JIS for Japanese archives.
        decodeFileName: (raw) => {
          try {
            return new TextDecoder('utf-8', { fatal: true }).decode(raw as Uint8Array)
          }
          catch {
            return new TextDecoder('shift-jis').decode(raw as Uint8Array)
          }
        },
      })
    }
    catch (error) {
      return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Failed to read ZIP: ${errorMessageFrom(error) ?? (String(error))}`)
    }
    const paths = Object.keys(zip.files).filter(path => !zip.files[path].dir)
    // NOTICE: `_data` is jszip's undocumented per-entry record; its public type omits the sizes entirely,
    // so this reads the private shape through a local cast (same trick as the spine probe).
    const sizes = new Map(paths.map((path) => {
      const raw = zip.files[path] as { _data?: { uncompressedSize?: number, compressedSize?: number } }
      return [path, raw._data?.uncompressedSize ?? raw._data?.compressedSize ?? 0]
    }))
    return inspectArchiveEntries(paths, sizes, file.name)
  }

  // Loose model file: it stands alone as a single-entry archive.
  const format = modelFormatOf(file.name)
  if (!format)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'MMD import expects a `.zip` archive or a `.pmx`/`.pmd` model file')
  return ok({
    name: basenameOf(file.name).replace(/\.(pmx|pmd)$/i, ''),
    modelPath: file.name,
    format,
    textureCount: 0,
    siblingVariants: [],
    estimatedSizeBytes: bytes.byteLength,
  })
}

/**
 * Normalize whatever the caller supplied into the ONE archive shape this driver stores.
 *
 * - a ZIP input is stored verbatim (no re-compress, no re-encode — the archive is the asset);
 * - a loose `.pmx`/`.pmd` (± texture files) is re-packed into a single-entry (or multi-entry) ZIP using the
 *   lowercased basenames; PMX texture references resolve by basename in the loader (the urlModifier rule), so
 *   flattening a dragged folder's paths is exactly what the legacy `{id}-textures` companion keyed by too.
 */
export async function normalizeMMDImportFiles(files: File[]): Promise<ContractResult<{ bytes: Uint8Array, format: MMDStoredFormat, inspection: MMDArchiveInspection }>> {
  const first = files[0]
  if (!first)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'MMD import needs at least one file')

  const single = await inspectMMDFile(first)
  if (!single.ok)
    return single

  const firstBytes = new Uint8Array(await first.arrayBuffer())
  if (isZipBytes(firstBytes))
    return ok({ bytes: firstBytes, format: 'zip', inspection: single.value })

  if (files.length === 1) {
    const zip = new JSZip()
    zip.file(basenameOf(first.name).toLowerCase(), firstBytes)
    return ok({
      bytes: new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })),
      format: single.value.format,
      inspection: single.value,
    })
  }

  // Multi-file input: the first file must be the model; pack every recognized file beside it.
  const zip = new JSZip()
  zip.file(basenameOf(first.name).toLowerCase(), firstBytes)
  for (const file of files.slice(1)) {
    const ext = extensionOf(file.name)
    if (modelFormatOf(file.name) !== undefined || MMD_TEXTURE_EXTENSIONS.includes(ext as typeof MMD_TEXTURE_EXTENSIONS[number]))
      zip.file(basenameOf(file.name).toLowerCase(), new Uint8Array(await file.arrayBuffer()))
  }
  return ok({
    bytes: new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })),
    format: single.value.format,
    inspection: single.value,
  })
}

export interface MMDProbeOptions {
  input: ModelProbeInput
  storage: HostStorageInterface
  driverId: ModelDriverId
  /** Called after a committed import, so the manager can be told to pull rows again. */
  notify: () => void
}

/**
 * `ModelProvider.probe` for this driver.
 *
 * The input is one package (a ZIP, or a model file first). A selection carries the adapter-minted ids; the
 * driver never invents one, and each selected entry settles independently (C21).
 */
export async function probeMMDFile(options: MMDProbeOptions): Promise<ContractResult<ModelProbeResult>> {
  const first = options.input.files[0]
  const recognizable = first !== undefined
    && (/\.zip$/i.test(first.name) || modelFormatOf(first.name) !== undefined || await isZipLike(first))
  if (!recognizable) {
    return ok({
      confidence: 0,
      parts: [],
      blockingFindings: ['MMD import expects a `.zip` archive or a `.pmx`/`.pmd` model file'],
      // Required by the shape even though `parts` is empty and there is nothing to select: a probe that cannot
      // read an input still answers with the commit callback, and the commit refuses with the same finding.
      confirmImport: () => Promise.resolve<ContractResult<ModelImportCommit>>(fail(ContractFailureCode.UNSUPPORTED_INPUT, 'MMD import expects a `.zip` archive or a `.pmx`/`.pmd` model file')),
    })
  }

  const inspected = await inspectMMDFile(first)
  if (!inspected.ok)
    return inspected

  const inspection = inspected.value
  const commit = (confirm: ModelConfirmOptions): Promise<ContractResult<ModelImportCommit>> =>
    commitMMDImport({
      files: options.input.files,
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
        meta: {
          format: inspection.format,
          // The footprint that matters to the storage gate: what the archive expands to (plan §6.2).
          sizeBytes: inspection.estimatedSizeBytes,
          textureCount: inspection.textureCount,
          ...(inspection.siblingVariants.length > 0
            ? { siblingVariants: inspection.siblingVariants }
            : {}),
        },
      },
    ],
    confirmImport: commit,
  })
}

/** A file whose extension lies but whose bytes are a ZIP (hosts hand over blobs named after nothing). */
async function isZipLike(file: File): Promise<boolean> {
  if (!/\.pmx|\.pmd|\.zip/i.test(file.name) && file.type !== 'application/zip' && file.type !== 'application/octet-stream')
    return false
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    return isZipBytes(head)
  }
  catch {
    return false
  }
}

interface CommitOptions {
  files: File[]
  inspection: MMDArchiveInspection
  storage: HostStorageInterface
  driverId: ModelDriverId
  selections: ModelImportSelection[]
  notify: () => void
}

async function commitMMDImport(options: CommitOptions): Promise<ContractResult<ModelImportCommit>> {
  const { files, inspection, storage, driverId, selections, notify } = options
  const normalized = await normalizeMMDImportFiles(files)
  if (!normalized.ok)
    return normalized

  const entries: ModelImportCommitEntry[] = []

  for (const selection of selections) {
    try {
      const record: StoredMMD = {
        modelId: selection.modelId,
        name: selection.name ?? inspection.name,
        importedAt: Date.now(),
        byteSize: normalized.value.bytes.byteLength,
        format: normalized.value.format,
        textureCount: inspection.textureCount,
        ...(inspection.siblingVariants.length > 0
          ? { siblingVariants: inspection.siblingVariants }
          : {}),
        profiles: [
          { profileId: selection.profileId, name: 'Default' },
        ],
        // Runtime discovery: the catalogue is empty until a mount loads and writes it back (`writeModelCatalogue`).
        morphs: [],
        resolvedSlots: [],
        gazeBones: [],
        motions: [],
      }
      // Write bytes and profile before the record: a half-written import that never appears in `listModels`
      // is the safe failure (the same order the VRM driver commits in).
      await writeModelBytes(storage, selection.modelId, normalized.value.bytes)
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
          meta: { format: record.format, textureCount: record.textureCount },
        }),
      })
    }
    catch (error) {
      entries.push({
        selection,
        result: fail(ContractFailureCode.INTERNAL, `Could not store the MMD model: ${errorMessageFrom(error) ?? (String(error))}`),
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
export async function importMMDFile(options: {
  files: File[]
  storage: HostStorageInterface
  driverId: ModelDriverId
  modelId: ModelId
  profileId: string
  notify: () => void
}): Promise<ContractResult<{ name: string }>> {
  const first = options.files[0]
  if (!first)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'MMD import needs at least one file')

  const inspected = await inspectMMDFile(first)
  if (!inspected.ok)
    return inspected

  const commit = await commitMMDImport({
    files: options.files,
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
