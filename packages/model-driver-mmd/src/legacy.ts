import type {
  ContractResult,
  HostStorageInterface,
  LegacyHandoverAsset,
  LegacyHandoverFile,
  LegacyHandoverMeta,
  LegacyHandoverPlacement,
  LegacyHandoverSettings,
  LegacyRestorePayload,
  ModelDriverLegacyHandoverEntry,
  ModelDriverLegacyHandoverReport,
  ModelId,
} from '@proj-airi/stage-renderer-sdk'

import type { MMDArchiveInspection } from './import-probe'

/**
 * The legacy entry the MMD driver retains for one migrated model, and the payload a revert reads back
 * (§6.5 step 3, D-16, D-9).
 *
 * Two obligations meet here and neither is optional:
 *
 *   - **retain.** `migrate` answers `retained: true` only when the payload is in this driver's own storage. That
 *     answer is what lets the host write `model-migration/{modelId}`; a driver that answered `true` and kept
 *     nothing would strand the model — the legacy copy may be deleted at commit, and a revert would then have no
 *     source at all.
 *   - **move, never copy.** The import that follows reads this entry by reference and drops the retained bytes
 *     once the model's own row holds them (D-16, D-17). This module stores the payload **once**, under
 *     `legacy.{modelId}`, and never next to the imported row.
 *
 * An MMD handover is the split-storage format: `files` carries the PMX/PMD **and** its texture companions in one
 * array (D-13 — the host reads the legacy `{id}-textures` record and appends those files; the driver re-packs them
 * into one archive at commit), `assets` carries the custom VMD files the legacy store kept under
 * `mmd-motion-{uuid}`, the two colliding placement systems arrive in `settings.values` / `placement` (see
 * `profile.ts` — the driver's own `settings.view` is a new vocabulary, not a re-read, P3-D25), and `outfits` is
 * legacy appearance this driver retains but does not convert.
 */
import JSZip from 'jszip'

import { ContractFailureCode, LEGACY_HANDOVER_SCHEMA_VERSION } from '@proj-airi/stage-renderer-sdk'

import { inspectArchiveEntries } from './import-probe'
import { MMD_DRIVER_ID } from './manifest'
import { base64ToBytes, bytesToBase64, readModelBytes } from './storage'

const LEGACY_PREFIX = 'legacy.'

const legacyKey = (modelId: ModelId) => `${LEGACY_PREFIX}${modelId}`

/** One retained file, with its bytes already encoded for the storage port. */
interface StoredLegacyFile {
  name: string
  mimeType?: string
  base64: string
}

/** One retained companion asset, with the legacy key it came from. */
interface StoredLegacyAsset extends StoredLegacyFile {
  key: string
  deleted?: boolean
}

/**
 * What is written under `legacy.{modelId}`.
 *
 * Every opaque member of the handover is kept as it arrived: the host interprets none of them
 * (`migration.ts`), and a revert must hand back the same values the legacy path rendered from. `legacyModelId`
 * is provenance, never identity — the model's own id is the one the adapter minted.
 */
export interface StoredMMDLegacyEntry {
  schemaVersion: number
  modelId: ModelId
  legacyModelId: string
  /** When the host built the handover, as it reported it. */
  createdAt: number
  /** When this driver wrote the entry — a retry keeps the first value, so the retention is not reset by a crash. */
  retainedAt: number
  meta: LegacyHandoverMeta
  settings?: LegacyHandoverSettings
  values?: Record<string, unknown>
  placement?: LegacyHandoverPlacement
  outfits?: unknown[]
  prompt?: string
  url?: string
  files?: StoredLegacyFile[]
  assets?: StoredLegacyAsset[]
}

const ok = <T>(value: T): ContractResult<T> => ({ ok: true, value })
const fail = (code: ContractFailureCode, message: string): ContractResult<never> => ({ ok: false, error: { code, message } })

export async function readRetainedLegacyEntry(
  storage: HostStorageInterface,
  modelId: ModelId,
): Promise<StoredMMDLegacyEntry | undefined> {
  return storage.get<StoredMMDLegacyEntry>(legacyKey(modelId))
}

/** Every retained entry, for a diagnostics surface or a transfer bundle (Phase 7). */
export async function listRetainedLegacyEntries(storage: HostStorageInterface): Promise<StoredMMDLegacyEntry[]> {
  const entries: StoredMMDLegacyEntry[] = []
  for (const key of await storage.keys()) {
    if (!key.startsWith(LEGACY_PREFIX))
      continue
    const entry = await storage.get<StoredMMDLegacyEntry>(key)
    if (entry && typeof entry === 'object' && typeof entry.modelId === 'string')
      entries.push(entry)
  }
  return entries
}

export async function removeRetainedLegacyEntry(storage: HostStorageInterface, modelId: ModelId): Promise<void> {
  await storage.remove(legacyKey(modelId))
}

function toStoredFile(file: LegacyHandoverFile): StoredLegacyFile {
  return {
    name: file.name,
    ...(file.mimeType ? { mimeType: file.mimeType } : {}),
    base64: bytesToBase64(file.bytes),
  }
}

function toStoredAsset(asset: LegacyHandoverAsset): StoredLegacyAsset {
  return {
    ...toStoredFile(asset),
    key: asset.key,
    ...(asset.deleted !== undefined ? { deleted: asset.deleted } : {}),
  }
}

function fromStoredFile(file: StoredLegacyFile): LegacyHandoverFile {
  return {
    name: file.name,
    ...(file.mimeType ? { mimeType: file.mimeType } : {}),
    bytes: base64ToBytes(file.base64),
  }
}

function fromStoredAsset(asset: StoredLegacyAsset): LegacyHandoverAsset {
  return {
    ...fromStoredFile(asset),
    key: asset.key,
    ...(asset.deleted !== undefined ? { deleted: asset.deleted } : {}),
  }
}

/**
 * Which members this driver will **never** interpret, named for the host so it keeps them alive itself.
 *
 * Being on this list is not an error: `url` names a preset/remote model the driver cannot import, `outfits` is
 * legacy-shaped appearance it does not convert yet, `assets` are the legacy custom-VMD companions (this driver
 * takes VMDs through its own motion panel, not through a migration guess), and every legacy settings key is one
 * this driver has no reader for — its own knobs live in `settings.view` (P3-D25). What is *not* on it — `meta`,
 * `placement`, `files` — is either used by the host record or consumed by the import that follows.
 */
export function unusedLegacyMembers(entry: ModelDriverLegacyHandoverEntry): string[] {
  const unused: string[] = []
  if (entry.url)
    unused.push('url')
  if (entry.outfits && entry.outfits.length > 0)
    unused.push('outfits')
  if (entry.assets && entry.assets.length > 0)
    unused.push('assets')
  // Retained for the revert, but the publication this driver makes is generated from the model's own catalogue
  // (P3-D13). Saying so is better than claiming a legacy prompt became the new one.
  if (entry.prompt !== undefined)
    unused.push('prompt')
  for (const key of Object.keys(entry.settings?.values ?? {}).sort())
    unused.push(`settings.values.${key}`)
  for (const key of Object.keys(entry.values ?? {}).sort())
    unused.push(`values.${key}`)
  return unused
}

function warningsFor(entry: ModelDriverLegacyHandoverEntry): string[] {
  const warnings: string[] = []
  if (entry.url && !entry.files?.length)
    warnings.push('This legacy model was a URL or preset, so there are no bytes to import; the entry is kept for a revert')
  if (entry.outfits && entry.outfits.length > 0)
    warnings.push('Legacy outfits are retained for a revert but are not converted to MMD profiles yet')
  if (entry.assets && entry.assets.length > 0)
    warnings.push('Legacy custom-VMD companions are retained for a revert; import them through the motion panel to use them')
  if (entry.prompt !== undefined)
    warnings.push('The legacy prompt is retained for a revert; the published prompt is generated from the model catalogue')
  return warnings
}

/**
 * Retain one model's legacy entry. Idempotent by contract, and it writes nothing else.
 *
 * A repeat after a crash — the driver wrote and the host's marker did not — must not fail and must not overwrite
 * the retained copy: the first write already carries the bytes a revert needs, and re-encoding them would be work
 * with no new information. A *different* legacy id under the same minted `modelId` is the one conflict this
 * answers, because accepting it would mean two legacy origins share one identity and a revert could only pick one.
 */
export async function migrateMMDEntry(
  storage: HostStorageInterface,
  entry: ModelDriverLegacyHandoverEntry,
): Promise<ContractResult<ModelDriverLegacyHandoverReport>> {
  if (entry.schemaVersion !== LEGACY_HANDOVER_SCHEMA_VERSION) {
    return fail(
      ContractFailureCode.UNSUPPORTED_INPUT,
      `This driver reads legacy handover schema ${LEGACY_HANDOVER_SCHEMA_VERSION}, not ${entry.schemaVersion}`,
    )
  }
  if (entry.driverId !== MMD_DRIVER_ID) {
    return fail(
      ContractFailureCode.UNSUPPORTED_INPUT,
      `This handover is for \`${entry.driverId}\`; the MMD driver is \`${MMD_DRIVER_ID}\``,
    )
  }
  if (!entry.modelId || !entry.legacyModelId) {
    return fail(ContractFailureCode.INVALID_ENVELOPE, 'A handover needs both the minted `modelId` and the `legacyModelId`')
  }

  const existing = await readRetainedLegacyEntry(storage, entry.modelId)
  if (existing && existing.legacyModelId !== entry.legacyModelId) {
    return fail(
      ContractFailureCode.MODEL_ID_CONFLICT,
      `\`${entry.modelId}\` already retains legacy model \`${existing.legacyModelId}\`; refusing to replace it with \`${entry.legacyModelId}\``,
    )
  }

  const report: ModelDriverLegacyHandoverReport = {
    retained: true,
    unused: unusedLegacyMembers(entry),
    warnings: warningsFor(entry),
  }

  // A repeated offer is the same offer. Answer with the same report and leave the retained bytes as they are.
  if (existing)
    return ok(report)

  const retained: StoredMMDLegacyEntry = {
    schemaVersion: LEGACY_HANDOVER_SCHEMA_VERSION,
    modelId: entry.modelId,
    legacyModelId: entry.legacyModelId,
    createdAt: entry.createdAt,
    retainedAt: Date.now(),
    meta: entry.meta,
    ...(entry.settings ? { settings: entry.settings } : {}),
    ...(entry.values ? { values: entry.values } : {}),
    ...(entry.placement ? { placement: entry.placement } : {}),
    ...(entry.outfits ? { outfits: entry.outfits } : {}),
    ...(entry.prompt !== undefined ? { prompt: entry.prompt } : {}),
    ...(entry.url ? { url: entry.url } : {}),
    ...(entry.files && entry.files.length > 0 ? { files: entry.files.map(toStoredFile) } : {}),
    ...(entry.assets && entry.assets.length > 0 ? { assets: entry.assets.map(toStoredAsset) } : {}),
  }

  await storage.set(legacyKey(entry.modelId), retained)
  return ok(report)
}

/**
 * Re-emit one model's retained legacy entry for a revert.
 *
 * The legacy path renders a PMX **plus separate texture files**, not an archive — so when the imported row
 * exists its archive is expanded back into that shape (the live copy, which may have been re-packed); when the
 * model was only retained so far, the retained files are returned exactly as they arrived. The retained entry is
 * **not** deleted: the contract keeps driver data either way, so the same model can be migrated again.
 */
export async function restoreMMDLegacyPayload(
  storage: HostStorageInterface,
  modelId: ModelId,
): Promise<ContractResult<LegacyRestorePayload>> {
  const retained = await readRetainedLegacyEntry(storage, modelId)
  if (!retained) {
    return fail(
      ContractFailureCode.ASSET_MISSING,
      `The MMD driver kept no legacy entry for \`${modelId}\`, so there is no legacy identity to restore`,
    )
  }

  const rowBytes = await readModelBytes(storage, modelId)
  let files: LegacyHandoverFile[] = []
  if (rowBytes)
    files = await expandArchive(rowBytes, retained.legacyModelId)
  // Nothing live — never imported yet, or a row whose archive no longer opens — falls back to the retained
  // bytes: a revert with no files would rebuild a legacy record that renders nothing at all.
  if (files.length === 0)
    files = (retained.files ?? []).map(fromStoredFile)

  return ok({
    schemaVersion: LEGACY_HANDOVER_SCHEMA_VERSION,
    driverId: MMD_DRIVER_ID,
    modelId: retained.modelId,
    legacyModelId: retained.legacyModelId,
    meta: retained.meta,
    ...(retained.values ? { values: retained.values } : {}),
    ...(retained.placement ? { placement: retained.placement } : {}),
    ...(retained.outfits ? { outfits: retained.outfits } : {}),
    ...(retained.prompt !== undefined ? { prompt: retained.prompt } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(retained.url ? { url: retained.url } : {}),
    ...(retained.assets && retained.assets.length > 0 ? { assets: retained.assets.map(fromStoredAsset) } : {}),
  })
}

/**
 * Archive bytes → the legacy file set: the model file first (named `${legacyModelId}.pmx|pmd`, the extension
 * the archive actually carries), then every remaining entry by its in-archive path — the same shape the host
 * built the handover from, because the archive was packed from it.
 */
async function expandArchive(bytes: Uint8Array, legacyModelId: string): Promise<LegacyHandoverFile[]> {
  try {
    const zip = await JSZip.loadAsync(bytes)
    const paths = Object.keys(zip.files).filter(path => !zip.files[path].dir)
    const files: LegacyHandoverFile[] = []
    for (const path of paths) {
      const content = await zip.files[path].async('uint8array')
      const format = path.toLowerCase().endsWith('.pmd') ? 'pmd' : 'pmx'
      const isModel = /\.(pmx|pmd)$/i.test(path)
      files.push({
        name: isModel ? `${legacyModelId}.${format}` : path.replace(/\\/g, '/'),
        bytes: content,
      })
    }
    // Model first: the host reads `files[0]` as the model blob when it rebuilds the legacy record.
    return files.sort((a, b) => Number(/\.(pmx|pmd)$/i.test(b.name)) - Number(/\.(pmx|pmd)$/i.test(a.name)))
  }
  catch {
    // A row whose archive cannot be read is worse than no row: answer with nothing and let the retained
    // copy stand — which is what the caller already holds when `rowBytes` was absent.
    return []
  }
}

/** Re-exported so the import entry and the restore path describe archives with one vocabulary. */
export type { MMDArchiveInspection }

/** Inspect a raw archive's own entries — the restore-side twin of the probe (shared pure listing logic). */
export async function inspectArchiveBytes(bytes: Uint8Array, archiveName: string): Promise<ContractResult<MMDArchiveInspection>> {
  try {
    const zip = await JSZip.loadAsync(bytes)
    const paths = Object.keys(zip.files).filter(path => !zip.files[path].dir)
    // `_data` is jszip's undocumented record; the public type omits sizes (see the probe's same NOTICE).
    const sizes = new Map(paths.map((path) => {
      const raw = zip.files[path] as { _data?: { uncompressedSize?: number } }
      return [path, raw._data?.uncompressedSize ?? 0]
    }))
    return inspectArchiveEntries(paths, sizes, archiveName)
  }
  catch (error) {
    return fail(ContractFailureCode.UNSUPPORTED_INPUT, `Failed to read ZIP: ${error instanceof Error ? error.message : String(error)}`)
  }
}
