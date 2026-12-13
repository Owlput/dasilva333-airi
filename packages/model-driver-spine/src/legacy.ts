/**
 * The legacy entry the Spine driver retains for one migrated model, and the payload a revert reads back
 * (§6.5 step 3, D-16, D-9).
 *
 * Same two obligations as the VRM and MMD entries — **retain** (a `retained: true` answer must be backed by
 * this driver's own storage, because the host deletes the legacy copy at commit) and **move, never copy**
 * (one write under `legacy.{modelId}`, read by reference by the import that follows).
 *
 * The Spine handover is the easy shape: the legacy per-model record **already stored the ZIP itself**
 * as the model blob, so a revert re-emits the archive verbatim instead of expanding it (contrast MMD, whose
 * legacy path rendered a PMX plus loose texture companions). `settings.values` carries the legacy store's
 * window-global keys — animation, skin, variant, position, scale, speed, hit-detection — and placement
 * arrives in `placement`; both are converted at import time by `convertLegacyProfileBody`, retained whole for
 * a revert, and every unread member is named in `unused` so the host keeps it alive (P3-D25: the driver's
 * own knobs live in `settings.view`, this is never a re-read).
 */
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

import type { SpineArchiveInspection } from './import-probe'
import type { SpineProfileBody } from './profile'

import { ContractFailureCode, LEGACY_HANDOVER_SCHEMA_VERSION } from '@proj-airi/stage-renderer-sdk'

import { inspectSpineArchiveBytes, inspectSpineFile, isZipBytes } from './import-probe'
import { SPINE_DRIVER_ID } from './manifest'
import { normalizeProfileBody } from './profile'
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
 * Every opaque member of the handover is kept as it arrived: the host interprets none of them, and a revert
 * must hand back the same values the legacy path rendered from. `legacyModelId` is provenance, never identity.
 */
export interface StoredSpineLegacyEntry {
  schemaVersion: number
  modelId: ModelId
  legacyModelId: string
  createdAt: number
  /** When this driver wrote the entry — a retry keeps the first value, so retention is not reset by a crash. */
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
): Promise<StoredSpineLegacyEntry | undefined> {
  return storage.get<StoredSpineLegacyEntry>(legacyKey(modelId))
}

/** Every retained entry, for a diagnostics surface or a transfer bundle (Phase 7). */
export async function listRetainedLegacyEntries(storage: HostStorageInterface): Promise<StoredSpineLegacyEntry[]> {
  const entries: StoredSpineLegacyEntry[] = []
  for (const key of await storage.keys()) {
    if (!key.startsWith(LEGACY_PREFIX))
      continue
    const entry = await storage.get<StoredSpineLegacyEntry>(key)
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
 * `url` names a remote/zip-source model the driver cannot import from a string, `outfits` is legacy-shaped
 * appearance this driver retains but does not convert, and every legacy settings key — the animation,
 * skin, variant, position, scale, speed, and hit-detection values the old Pinia store broadcast window-wide —
 * is one this driver has no reader for. What is *not* on the list — `meta`, `placement`, `files` — is either
 * used by the host record or consumed by the import that follows.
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
  // (P3-D13). Saying so beats claiming a legacy prompt became the new one.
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
    warnings.push('This legacy model pointed at a URL, so there are no bytes to import; the entry is kept for a revert')
  if (entry.outfits && entry.outfits.length > 0)
    warnings.push('Legacy outfits are retained for a revert but are not converted to Spine profiles yet')
  if (entry.assets && entry.assets.length > 0)
    warnings.push('Legacy companion assets are retained for a revert; Spine imports every file inside the archive')
  if (entry.prompt !== undefined)
    warnings.push('The legacy prompt is retained for a revert; the published prompt is generated from the model catalogue')
  return warnings
}

/**
 * Retain one model's legacy entry. Idempotent by contract, and it writes nothing else.
 *
 * A repeat after a crash must not fail and must not overwrite the retained copy; a *different* legacy id
 * under the same minted `modelId` is the one conflict this answers (`MODEL_ID_CONFLICT`) — two legacy origins
 * cannot share one identity when a revert can only pick one.
 */
export async function migrateSpineEntry(
  storage: HostStorageInterface,
  entry: ModelDriverLegacyHandoverEntry,
): Promise<ContractResult<ModelDriverLegacyHandoverReport>> {
  if (entry.schemaVersion !== LEGACY_HANDOVER_SCHEMA_VERSION) {
    return fail(
      ContractFailureCode.UNSUPPORTED_INPUT,
      `This driver reads legacy handover schema ${LEGACY_HANDOVER_SCHEMA_VERSION}, not ${entry.schemaVersion}`,
    )
  }
  if (entry.driverId !== SPINE_DRIVER_ID) {
    return fail(
      ContractFailureCode.UNSUPPORTED_INPUT,
      `This handover is for \`${entry.driverId}\`; the Spine driver is \`${SPINE_DRIVER_ID}\``,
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

  const retained: StoredSpineLegacyEntry = {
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
 * The legacy path fed the ZIP straight to its loader, so when the imported row exists its archive **is** the
 * legacy `src` blob — re-emitted under the legacy name, not expanded. When the model was only retained so
 * far, or the live archive no longer opens, the retained files come back exactly as they arrived. The
 * retained entry is **not** deleted: the contract keeps driver data either way.
 */
export async function restoreSpineLegacyPayload(
  storage: HostStorageInterface,
  modelId: ModelId,
): Promise<ContractResult<LegacyRestorePayload>> {
  const retained = await readRetainedLegacyEntry(storage, modelId)
  if (!retained) {
    return fail(
      ContractFailureCode.ASSET_MISSING,
      `The Spine driver kept no legacy entry for \`${modelId}\`, so there is no legacy identity to restore`,
    )
  }

  const rowBytes = await readModelBytes(storage, modelId)
  let files: LegacyHandoverFile[] = []
  if (rowBytes && await looksLikeZip(rowBytes))
    files = [{ name: `${retained.legacyModelId}.zip`, mimeType: 'application/zip', bytes: rowBytes }]
  if (files.length === 0)
    files = (retained.files ?? []).map(fromStoredFile)

  return ok({
    schemaVersion: LEGACY_HANDOVER_SCHEMA_VERSION,
    driverId: SPINE_DRIVER_ID,
    modelId: retained.modelId,
    legacyModelId: retained.legacyModelId,
    meta: retained.meta,
    ...(retained.settings ? { settings: retained.settings } : {}),
    ...(retained.values ? { values: retained.values } : {}),
    ...(retained.placement ? { placement: retained.placement } : {}),
    ...(retained.outfits ? { outfits: retained.outfits } : {}),
    ...(retained.prompt !== undefined ? { prompt: retained.prompt } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(retained.url ? { url: retained.url } : {}),
    ...(retained.assets && retained.assets.length > 0 ? { assets: retained.assets.map(fromStoredAsset) } : {}),
  })
}

async function looksLikeZip(bytes: Uint8Array): Promise<boolean> {
  // The row always holds the archive the import normalized (a loose skeleton was re-packed at commit), so a
  // non-ZIP row means hand-restored bytes; fall back to the retained files rather than lie about the format.
  return isZipBytes(bytes)
}

/** Inspect raw bytes of an archive or a lone skeleton — the restore-side twin of the probe. */
export async function inspectLegacyHandoverBytes(file: LegacyHandoverFile): Promise<ContractResult<SpineArchiveInspection>> {
  if (isZipBytes(file.bytes) || isZipFile(file.name))
    return inspectSpineArchiveBytes(file.bytes, file.name)
  return inspectSpineFile(new File([new Uint8Array(file.bytes)], file.name))
}

/**
 * Convert the retained handover into the profile body this driver draws (D-9: conversion is the driver's,
 * never the host's).
 *
 * The legacy store's members map one by one: window-global `position`/`scale` → per-profile placement,
 * `current-variant`/`current-skin` → the two outfit axes, `current-animation.name` → the idle. Members with
 * no driver concept (animation-speed is kept, but hit-detection, radial radius, and the availability caches
 * are not) stay in the retained entry, surfaced through `unused`. Absent members stay absent — the default
 * look, not a zero.
 */
export function convertLegacyProfileBody(
  entry: Pick<StoredSpineLegacyEntry, 'values' | 'placement'>,
): SpineProfileBody {
  const values = entry.values ?? {}
  const body: Record<string, unknown> = {}

  const placement = entry.placement
  if (placement) {
    const offset = placement as { x?: unknown, y?: unknown, position?: { x?: unknown, y?: unknown }, scale?: unknown }
    const x = offset.x ?? offset.position?.x
    const y = offset.y ?? offset.position?.y
    if (typeof x === 'number' && Number.isFinite(x))
      body.offsetX = Math.round(Math.min(2000, Math.max(-2000, x)))
    if (typeof y === 'number' && Number.isFinite(y))
      body.offsetY = Math.round(Math.min(2000, Math.max(-2000, y)))
    if (typeof offset.scale === 'number' && Number.isFinite(offset.scale))
      body.scale = offset.scale
  }

  const position = values.position as { x?: unknown, y?: unknown } | undefined
  if (position && body.offsetX === undefined && typeof position.x === 'number' && Number.isFinite(position.x))
    body.offsetX = Math.round(Math.min(2000, Math.max(-2000, position.x)))
  if (position && body.offsetY === undefined && typeof position.y === 'number' && Number.isFinite(position.y))
    body.offsetY = Math.round(Math.min(2000, Math.max(-2000, position.y)))
  if (typeof values.scale === 'number' && Number.isFinite(values.scale) && body.scale === undefined)
    body.scale = values.scale

  if (typeof values.currentVariant === 'string' && values.currentVariant.length > 0)
    body.variant = values.currentVariant
  if (typeof values.currentSkin === 'string' && values.currentSkin.length > 0)
    body.skin = values.currentSkin

  const animation = values.currentAnimation as { name?: unknown } | undefined
  if (typeof animation?.name === 'string' && animation.name.length > 0)
    body.idle = animation.name

  if (typeof values.animationSpeed === 'number' && Number.isFinite(values.animationSpeed))
    body.animationSpeed = values.animationSpeed

  const idleAnimations = values.idleAnimations
  if (Array.isArray(idleAnimations))
    body.idleAnimations = idleAnimations

  return normalizeProfileBody(body)
}

/**
 * Import-by-reference for the migration path: locate the archive inside the retained entry (files first —
 * the host hands the display-model blob as `files[0]` — then any ZIP-shaped file), inspect it, and report
 * what the record will carry. The caller commits through the same `probe`/`confirm` pair as a user import.
 */
export async function inspectLegacyHandoverFiles(
  files: LegacyHandoverFile[],
): Promise<ContractResult<{ inspection: SpineArchiveInspection, file: LegacyHandoverFile }>> {
  for (const file of files) {
    if (isZipFile(file.name) || isZipBytesSilent(file.bytes)) {
      const inspected = await inspectSpineArchiveBytes(file.bytes, file.name)
      if (inspected.ok)
        return ok({ inspection: inspected.value, file })
      // A ZIP by name that does not open is a corruption finding, not a hint to try the next file.
      if (isZipBytesSilent(file.bytes))
        return inspected
    }
  }
  // Loose skeleton(s): the first skeleton file describes the import; commit re-packs the rest.
  for (const file of files) {
    if (/\.(skel|json)$/i.test(file.name) && !/model0\.json$/i.test(file.name)) {
      const inspected = await inspectLegacyHandoverBytes(file)
      if (inspected.ok)
        return ok({ inspection: inspected.value, file })
      return inspected
    }
  }
  return fail(ContractFailureCode.UNSUPPORTED_INPUT, 'The legacy handover carried no Spine archive or skeleton file')
}

function isZipFile(name: string): boolean {
  return /\.zip$/i.test(name)
}

function isZipBytesSilent(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
}

/** Re-exported so the import entry and the restore path describe archives with one vocabulary. */
export type { SpineArchiveInspection }
