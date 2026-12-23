import type { ContractResult, HostStorageInterface, ModelConfirmOptions, ModelDriverId, ModelId, ModelImportCommit, ModelImportCommitEntry, ModelImportSelection, ModelProbeInput, ModelProbeResult } from '@proj-airi/stage-renderer-sdk'

import type { SpineVariantLayout } from './spine/layout'
import type { SpineModel0 } from './spine/model0'
import type { StoredSpine } from './storage'

/**
 * Reading a Spine package without rendering it.
 *
 * The whole of `probe`'s format work: list the archive, pair skeletons with atlases, count pages, report the
 * **uncompressed** footprint (plan §6.2) — and, distinctive to this format, **read the skeleton version**,
 * because it selects which of the three runtimes will parse the file. The legacy probe refused to parse at all
 * (`spine-validator.ts` inspects the listing only); the driver reads the primary skeleton because a version
 * discovered at import is a version the mount never has to guess at. Binary headers live in the first bytes
 * and JSZip hands back the whole entry — skeleton sizes are single-digit MB at worst, well under the archive.
 *
 * **The archive is the asset** (D5): a ZIP is stored verbatim, never re-packed (except a Spine 3.x archive,
 * which the driver upgrades to 4.1 before storing). Loose files (a dragged
 * skeleton + atlas + textures) are re-packed once, at commit — with basenames kept **case-preserving**, unlike
 * the MMD driver's lowercasing: Spine atlas page lines are matched case-sensitively against the archive, and
 * silently renaming `Body.png` to `body.png` is precisely how a loose import used to lose its textures.
 */
import JSZip from 'jszip'

import { errorMessageFrom } from '@moeru/std'
import { ContractFailureCode } from '@proj-airi/stage-renderer-sdk'

import { upgradeLegacySpineZip } from './spine/converter/upgrade-zip'
import { basename, detectSpineVariants, dirname, extensionOf, isAudioPath, isMacOSJunk } from './spine/layout'
import { parseModel0 } from './spine/model0'
import { DEFAULT_SPINE_VERSION, detectSpineVersionFromBinary, detectSpineVersionFromJson } from './spine/version'
import { writeModelBytes, writeModelRecord, writeProfile } from './storage'

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
function fail(code: ContractFailureCode, message: string): ContractResult<never> {
  return {
    ok: false,
    error: { code, message },
  }
}

export interface SpineArchiveInspection {
  /** Primary variant's skeleton basename without extension, else the archive name. */
  name: string
  /** Every skeleton+atlas pair found, in detection order (first is primary). */
  variants: SpineVariantLayout[]
  /** `major.minor` from the primary variant's skeleton; the legacy default when undetectable. */
  spineVersion: string
  textureCount: number
  audioCount: number
  /** The sidecar of the primary variant, when the archive carries one. */
  model0?: SpineModel0
  /** Sum of uncompressed entry sizes; the migration/storage gate compares against this (plan §6.2). */
  estimatedSizeBytes: number
  /** Non-blocking things the user should hear about (a second unreferenced atlas, missing textures). */
  warnings: string[]
}

/**
 * Pure listing inspection: pairing, counts, footprint, findings.
 *
 * Everything short of the version (which needs skeleton bytes). An archive with no atlas at all, or atlases
 * with no skeleton to pair, fails with the same words the legacy validator used to throw.
 */
export function inspectSpineListing(
  paths: string[],
  atlasTexts: Record<string, string>,
  sizes: Map<string, number>,
  archiveName: string,
): ContractResult<Omit<SpineArchiveInspection, 'spineVersion' | 'model0'>> {
  const clean = paths.map(path => path.replace(/\\/g, '/')).filter(path => !isMacOSJunk(path))
  const entries = Object.fromEntries(clean.map(path => [path, path]))
  const texts: Record<string, string> = {}
  for (const path of clean) {
    if (atlasTexts[path] !== undefined)
      texts[path] = atlasTexts[path]
  }

  const variants = detectSpineVariants(entries, texts)
  if (variants.length === 0) {
    const hasAtlas = clean.some(path => extensionOf(path) === '.atlas' || path.toLowerCase().endsWith('.atlas.txt'))
    return fail(
      ContractFailureCode.UNSUPPORTED_INPUT,
      hasAtlas
        ? 'No skeleton (`.skel` or `.json`) paired with an `.atlas` was found in this archive'
        : 'Spine import needs a `.zip` containing a `.atlas` file and its skeleton',
    )
  }

  const warnings: string[] = []
  let textureCount = 0
  let audioCount = 0
  let estimatedSizeBytes = 0
  const claimed = new Set<string>()
  for (const variant of variants) {
    claimed.add(variant.layout.skeletonPath)
    claimed.add(variant.layout.atlasPath)
    for (const texture of variant.layout.texturePaths)
      claimed.add(texture)
    if (variant.layout.texturePaths.length === 0)
      warnings.push(`Variant ${variant.name}: the atlas references no texture page that exists in the archive`)
  }
  textureCount = variants[0].layout.texturePaths.length
  for (const path of clean) {
    estimatedSizeBytes += sizes.get(path) ?? 0
    if (!claimed.has(path) && isAudioPath(path))
      audioCount += 1
  }
  // A second atlas whose pairing produced no variant is a packaging smell worth surfacing, not a refusal.
  const orphanAtlases = clean.filter(path => !variants.some(v => v.layout.atlasPath === path) && (extensionOf(path) === '.atlas' || path.toLowerCase().endsWith('.atlas.txt')))
  if (orphanAtlases.length > 0)
    warnings.push(`${orphanAtlases.length} atlas file(s) in the archive pair with no skeleton and will be ignored`)

  const primary = variants[0]
  return ok({
    name: basename(primary.layout.skeletonPath).replace(/\.(skel|json)$/i, '') || basename(archiveName).replace(/\.zip$/i, ''),
    variants,
    textureCount,
    audioCount,
    estimatedSizeBytes,
    warnings,
  })
}

/** Version of one skeleton's bytes, with the legacy default when nothing parses. */
export function spineVersionOfSkeleton(data: Uint8Array | string, format: 'binary' | 'json'): string {
  const detected = format === 'binary'
    ? data instanceof Uint8Array
      ? detectSpineVersionFromBinary(data)
      : undefined
    : detectSpineVersionFromJson(typeof data === 'string'
        ? data
        : '')
  return detected ?? DEFAULT_SPINE_VERSION
}

/** Read the primary skeleton and the sidecar out of a loaded archive. */
async function readArchiveExtras(zip: JSZip, variants: SpineVariantLayout[], files: Record<string, string>): Promise<{ spineVersion: string, model0?: SpineModel0 }> {
  const primary = variants[0].layout
  let skeletonData: Uint8Array | string
  if (primary.skeletonFormat === 'binary') {
    const buffer = await zip.files[primary.skeletonPath].async('arraybuffer')
    // NOTICE: zero-offset copy — the same slice-buffer hazard the mount patches around (`spine-zip-loader.ts:361`).
    skeletonData = new Uint8Array(buffer.slice(0))
  }
  else {
    skeletonData = await zip.files[primary.skeletonPath].async('string')
  }
  const spineVersion = spineVersionOfSkeleton(skeletonData, primary.skeletonFormat)
  const model0Path = Object.keys(files).find(path => basename(path) === 'model0.json')
  const model0 = model0Path
    ? parseModel0(await zip.files[model0Path].async('string'))
    : undefined
  return { spineVersion, model0 }
}

export async function loadSpineArchive(bytes: Uint8Array): Promise<ContractResult<JSZip>> {
  try {
    return ok(await JSZip.loadAsync(bytes, {
      // The legacy extractor's name-decoding rule, verbatim: UTF-8 first, Shift-JIS for Japanese archives.
      decodeFileName: (raw) => {
        try {
          return new TextDecoder('utf-8', { fatal: true }).decode(raw as Uint8Array)
        }
        catch {
          return new TextDecoder('shift-jis').decode(raw as Uint8Array)
        }
      },
    }))
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Failed to read ZIP: ${errorMessageFrom(error) ?? (String(error))}`)
  }
}

export function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
}

/**
 * Inspect raw archive bytes — the same function describes a dropped file and the bytes of a stored archive,
 * so both answers come from one code path.
 */
export async function inspectSpineArchiveBytes(bytes: Uint8Array, archiveName: string): Promise<ContractResult<SpineArchiveInspection>> {
  const loaded = await loadSpineArchive(bytes)
  if (!loaded.ok)
    return loaded
  const zip = loaded.value
  const paths = Object.keys(zip.files).filter(path => !zip.files[path].dir)
  // JSZip exposes the deflate record only on its private `_data`; it is the sole per-entry size source before
  // an entry is inflated, so the read is cast, defaulted, and never depended on (a missing size is 0, and the
  // storage gate re-measures after commit anyway).
  const sizes = new Map(paths.map((path) => {
    const raw = zip.files[path] as { _data?: { uncompressedSize?: number, compressedSize?: number } }
    return [path, raw._data?.uncompressedSize ?? raw._data?.compressedSize ?? 0]
  }))
  const atlasTexts: Record<string, string> = {}
  for (const path of paths) {
    if (extensionOf(path) === '.atlas' || path.toLowerCase().endsWith('.atlas.txt'))
      atlasTexts[path] = await zip.files[path].async('string')
  }
  const listing = inspectSpineListing(paths, atlasTexts, sizes, archiveName)
  if (!listing.ok)
    return listing
  const extras = await readArchiveExtras(zip, listing.value.variants, Object.fromEntries(paths.map(path => [path, path])))
  return ok({
    ...listing.value,
    ...extras,
  })
}

/**
 * Inspect one input: a ZIP archive, or a bare skeleton (whose companions are supplied at commit via the
 * re-pack path — a lone `.skel` probes as a one-variant archive with a texture warning).
 */
export async function inspectSpineFile(file: File): Promise<ContractResult<SpineArchiveInspection>> {
  let bytes: Uint8Array
  try {
    // NOTICE: arrayBuffer() before JSZip — jszip's Blob support goes through FileReader, absent in Node.
    bytes = new Uint8Array(await file.arrayBuffer())
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Could not read the file: ${errorMessageFrom(error) ?? (String(error))}`)
  }

  if (isZipBytes(bytes) || /\.zip$/i.test(file.name))
    return inspectSpineArchiveBytes(bytes, file.name)

  // Loose skeleton: it stands alone; companions (atlas/textures) join at commit through the re-pack.
  const ext = extensionOf(file.name)
  if (ext !== '.skel' && ext !== '.json')
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'Spine import expects a `.zip` archive or skeleton (`.skel`/`.json`) with its `.atlas`')
  const data = ext === '.skel'
    ? bytes
    : new TextDecoder().decode(bytes)
  const layout: SpineVariantLayout = {
    name: basename(file.name).replace(/\.(skel|json)$/i, ''),
    layout: {
      skeletonPath: file.name,
      skeletonFormat: ext === '.skel'
        ? 'binary'
        : 'json',
      atlasPath: `${dirname(file.name)}${basename(file.name).replace(/\.(skel|json)$/i, '')}.atlas`,
      texturePaths: [],
    },
    premultipliedAlpha: false,
  }
  return ok({
    name: layout.name,
    variants: [layout],
    spineVersion: spineVersionOfSkeleton(data, layout.layout.skeletonFormat),
    textureCount: 0,
    audioCount: 0,
    estimatedSizeBytes: bytes.byteLength,
    warnings: ['Loose skeleton imported without an atlas — include the `.atlas` and texture files in the same drop for it to render'],
  })
}

/**
 * Normalize whatever the caller supplied into the ONE archive shape this driver stores.
 *
 * A ZIP input is stored verbatim unless its skeleton needs the Spine 3.x runtime upgrade. Loose files are
 * re-packed into one ZIP keyed by **case-preserved** basenames (single-level: folder structure collapses,
 * which is what a dragged outfit folder becomes once the OS hands over flat `File` objects). Because the
 * drop flattened the paths, the listing is re-inspected against the names the stored archive will actually
 * have, and the version is read from the skeleton file itself rather than trusting the probe's first file.
 */
async function upgradeSpineArchiveIfNeeded(
  bytes: Uint8Array,
  inspection: SpineArchiveInspection,
  archiveName: string,
): Promise<ContractResult<{ bytes: Uint8Array, inspection: SpineArchiveInspection }>> {
  if (!inspection.spineVersion.startsWith('3.'))
    return ok({ bytes, inspection })

  try {
    const upgraded = await upgradeLegacySpineZip(bytes)
    if (!upgraded)
      return fail(ContractFailureCode.INVALID_PACKAGE, 'Spine 3.x skeleton detected but no skeleton entry could be upgraded')
    const inspected = await inspectSpineArchiveBytes(upgraded.bytes, archiveName)
    if (!inspected.ok)
      return inspected
    return ok({ bytes: upgraded.bytes, inspection: inspected.value })
  }
  catch (error) {
    return fail(ContractFailureCode.ASSET_CORRUPT, `Could not upgrade the Spine 3.x skeleton: ${errorMessageFrom(error) ?? (String(error))}`)
  }
}

export async function normalizeSpineImportFiles(files: File[]): Promise<ContractResult<{ bytes: Uint8Array, inspection: SpineArchiveInspection }>> {
  const first = files[0]
  if (!first)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'Spine import needs at least one file')

  const firstBytes = new Uint8Array(await first.arrayBuffer())
  const single = await inspectSpineFile(first)
  if (!single.ok)
    return single

  if (isZipBytes(firstBytes))
    return upgradeSpineArchiveIfNeeded(firstBytes, single.value, first.name)

  const zip = new JSZip()
  const atlasTexts: Record<string, string> = {}
  const sizes = new Map<string, number>()
  const contents = new Map<string, Uint8Array>()
  for (const file of files) {
    const name = basename(file.name)
    if (isMacOSJunk(name))
      continue
    const content = new Uint8Array(await file.arrayBuffer())
    zip.file(name, content)
    contents.set(name, content)
    sizes.set(name, content.byteLength)
    if (extensionOf(name) === '.atlas' || name.toLowerCase().endsWith('.atlas.txt'))
      atlasTexts[name] = new TextDecoder().decode(content)
  }

  const paths = [
    ...sizes.keys(),
  ]
  const listing = inspectSpineListing(paths, atlasTexts, sizes, first.name)
  if (!listing.ok)
    return listing

  const primary = listing.value.variants[0].layout
  const skeleton = contents.get(primary.skeletonPath)
  const skeletonData = primary.skeletonFormat === 'binary'
    ? skeleton
    : skeleton === undefined
      ? undefined
      : new TextDecoder().decode(skeleton)
  const spineVersion = skeletonData === undefined
    ? single.value.spineVersion
    : spineVersionOfSkeleton(skeletonData, primary.skeletonFormat)
  const model0Raw = contents.get('model0.json')
  const model0 = model0Raw
    ? parseModel0(new TextDecoder().decode(model0Raw))
    : undefined

  const inspection: SpineArchiveInspection = {
    ...listing.value,
    spineVersion,
    ...(model0
      ? { model0 }
      : {}),
  }
  return upgradeSpineArchiveIfNeeded(
    new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' })),
    inspection,
    first.name,
  )
}

export interface SpineProbeOptions {
  input: ModelProbeInput
  storage: HostStorageInterface
  driverId: ModelDriverId
  /** Called after a committed import, so the manager can be told to pull rows again. */
  notify: () => void
}

/**
 * `ModelProvider.probe` for this driver.
 *
 * The input is one package (a ZIP, or skeleton files first). Each selected entry settles independently (C21).
 */
export async function probeSpineFile(options: SpineProbeOptions): Promise<ContractResult<ModelProbeResult>> {
  const first = options.input.files[0]
  const recognizable = first !== undefined
    && (/\.zip|\.skel|\.json$/i.test(first.name) || first.type === 'application/zip' || first.type === 'application/octet-stream' || await isZipLike(first))
  if (!recognizable) {
    const message = 'Spine import expects a `.zip` archive containing an `.atlas` and its skeleton'
    return ok({
      confidence: 0,
      parts: [],
      blockingFindings: [message],
      // Required by the shape even though there is nothing to select: a probe that cannot read an input
      // still answers with the commit callback, and the commit refuses with the same finding.
      confirmImport: () => Promise.resolve<ContractResult<ModelImportCommit>>(fail(ContractFailureCode.UNSUPPORTED_INPUT, message)),
    })
  }

  const inspected = await inspectSpineFile(first)
  if (!inspected.ok)
    return inspected

  const inspection = inspected.value
  const commit = (confirm: ModelConfirmOptions): Promise<ContractResult<ModelImportCommit>> =>
    commitSpineImport({
      files: options.input.files,
      storage: options.storage,
      driverId: options.driverId,
      selections: confirm.selections,
      notify: options.notify,
    })

  // ONE part: the archive imports as one model; its variants are outfit state on the profile, not separate
  // models (the VRM driver's wardrobe analogy, not MMD's competing-parts one).
  return ok({
    confidence: 1,
    name: inspection.name,
    parts: [
      {
        partIndex: 0,
        name: inspection.name,
        meta: {
        // Display-only format hint (contract): the probed file's own extension, defaulted to the archive.
          format: extensionOf(first.name).slice(1) || 'zip',
          // The footprint that matters to the storage gate: what the archive expands to (plan §6.2).
          sizeBytes: inspection.estimatedSizeBytes,
          spineVersion: inspection.spineVersion,
          variantCount: inspection.variants.length,
          textureCount: inspection.textureCount,
          ...(inspection.audioCount > 0
            ? { audioCount: inspection.audioCount }
            : {}),
          ...(inspection.warnings.length > 0
            ? { warnings: inspection.warnings }
            : {}),
        },
      },
    ],
    confirmImport: commit,
  })
}

/** A file whose extension lies but whose bytes are a ZIP (hosts hand over blobs named after nothing). */
async function isZipLike(file: File): Promise<boolean> {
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
  storage: HostStorageInterface
  driverId: ModelDriverId
  selections: ModelImportSelection[]
  notify: () => void
}

async function commitSpineImport(options: CommitOptions): Promise<ContractResult<ModelImportCommit>> {
  const { files, storage, driverId, selections, notify } = options
  const normalized = await normalizeSpineImportFiles(files)
  if (!normalized.ok)
    return normalized
  const effectiveInspection = normalized.value.inspection

  const entries: ModelImportCommitEntry[] = []

  for (const selection of selections) {
    try {
      const record: StoredSpine = {
        modelId: selection.modelId,
        name: selection.name ?? effectiveInspection.name,
        importedAt: Date.now(),
        byteSize: normalized.value.bytes.byteLength,
        spineVersion: effectiveInspection.spineVersion,
        variants: effectiveInspection.variants,
        ...(effectiveInspection.model0
          ? { model0: effectiveInspection.model0 }
          : {}),
        profiles: [
          { profileId: selection.profileId, name: 'Default' },
        ],
        // Runtime discovery: the catalogue is empty until a mount loads and writes it back.
        animations: [],
        skins: [],
        resolvedEmotions: [],
      }
      // Write bytes and profile before the record: a half-written import that never appears in `listModels`
      // is the safe failure (the same order the VRM and MMD drivers commit in).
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
          meta: { spineVersion: record.spineVersion, variantCount: record.variants.length },
        }),
      })
    }
    catch (error) {
      entries.push({
        selection,
        result: fail(ContractFailureCode.INTERNAL, `Could not store the Spine model: ${errorMessageFrom(error) ?? (String(error))}`),
      })
    }
  }

  notify()
  return ok({ entries })
}

/**
 * The one-call import a driver surface (today: the dev route) uses.
 *
 * Mints nothing: the caller passes ids the host minted, exactly as the two-phase import does. A selection
 * whose `partIndex` names a variant pins the profile to that outfit.
 */
export async function importSpineFile(options: {
  files: File[]
  storage: HostStorageInterface
  driverId: ModelDriverId
  modelId: ModelId
  profileId: string
  notify: () => void
}): Promise<ContractResult<{ name: string }>> {
  const first = options.files[0]
  if (!first)
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'Spine import needs at least one file')

  const inspected = await inspectSpineFile(first)
  if (!inspected.ok)
    return inspected

  const commit = await commitSpineImport({
    files: options.files,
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
