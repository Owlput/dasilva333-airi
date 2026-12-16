/**
 * The MMD driver's own storage layout, inside the namespace the host gives it.
 *
 * Keys are relative; the adapter adds the driver's prefix (`airi-driver.{id}.`) on the way in and strips it on
 * the way out, so this module never learns where the data physically lives (plan §4.6, `host/storage.ts`).
 *
 * ```text
 * model.{modelId}                    StoredMMDModel — name, byte size, profiles, discovered catalogue
 * model.{modelId}.bytes              the ZIP archive (a loose .pmx/.pmd is re-packed at import), raw bytes (P3-D32)
 * model.{modelId}.profile.{id}       a profile body (JSON-safe, driver-defined)
 * model.{modelId}.motion.{mid}       one custom VMD record (name, size, createdAt)
 * model.{modelId}.motion.{mid}.bytes the motion file itself
 * ```
 *
 * **Why `.` and not `/`.** The window's storage is `unstorage` over IndexedDB, and `unstorage` normalizes every
 * `/` (and `\`) in a key to `:` — a `/`-separated layout comes back as a different string than the one that went
 * in, and a prefix scan has to undo that conversion. `.` round-trips verbatim (P3-D24). The prompt's own key
 * (`model.{modelId}.profile.{profileId}.prompt`) is declared in `prompt.ts`, beside the code that reads it.
 *
 * **One archive, whatever the input was** (plan §6.2 "own the texture companion"): the legacy renderer stored an
 * extracted PMX plus a second `{id}-textures` companion whose enumeration every consumer had to remember to
 * exclude (docs/data-catalog.md). The driver inverts that — `confirmImport` receives the whole file set, re-packs
 * loose models+textures into a single JSZip with lowercased relative paths (the layout `mmd-zip-loader.ts`
 * already resolves), and one `.bytes` key carries everything. Load extracts, exactly like the ZIP input did.
 *
 * Custom VMDs are namespaced **under the model**: a motion retargets against one rig's bone naming (a 0-track
 * load against a mismatched rig is the everyday failure, `MMD.vue:617-622`), and deleting a model sweeps its
 * motions with it.
 */
import type { HostStorageInterface, ModelId, ModelProfileId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { MMDProfileBody } from './profile'
import type { MMDStore } from './settings'

import { normalizeProfileBody } from './profile'

export type MMDStoredFormat = 'zip' | 'pmx' | 'pmd'

export interface StoredMMDMorph {
  /** The morph name as the model spells it (JP-first: 笑い, ウインク, あ). Stable across sessions. */
  name: string
  /** The logical slot this raw name resolved to on the last load, when one did (see `morph.ts`). */
  slot?: string
}

export interface StoredMMDMotion {
  /** `motion.{motionId}` for a custom VMD; stable across sessions. */
  key: string
  label: string
  /** Set when a mount has played the clip and measured it; advisory only. */
  durationMs?: number
}

/**
 * One Studio annotation, keyed by a stable name in `StoredMMD.slotNotes` / `motionNotes`.
 *
 * The fields mean what they mean in the other drivers: `label` is the human-facing display name,
 * `description` a note for the human alone, `callName` the name published inside ACT tokens (the raw slot or
 * VMD name stays resolvable forever — see `./annotations`), `promptNote` what the model reads, falling back
 * to `description`.
 */
export interface MMDAnnotationEntry {
  label?: string
  description?: string
  callName?: string
  promptNote?: string
}

export interface StoredMMD {
  modelId: ModelId
  name: string
  authorName?: string
  importedAt: number
  /** Byte size of the stored archive. Reported as the row's advisory `byteSize`. */
  byteSize: number
  /** What `model.{id}.bytes` holds; `pmx`/`pmd` archives are single-entry ZIPs by import-time re-packing. */
  format: MMDStoredFormat
  /** Number of texture/toon entries carried with the model. The probe counts them; a load verifies against it. */
  textureCount: number
  /** Other PMX/PMD files found in the archive — recorded, not selectable after import (plan §6.2: one part wins). */
  siblingVariants?: string[]
  profiles: Array<{ profileId: ModelProfileId, name: string }>
  /**
   * Raw morph names, cached by the first mount that loaded the model (runtime discovery, CapabilityDiscoveryMode
   * .RUNTIME: the probe never parses the binary). Empty until a load has happened — the row renders name-only.
   */
  morphs: StoredMMDMorph[]
  /** Logical slots (`vowelA`…`serious`) that resolved on the last load; the expression vocabulary. */
  resolvedSlots: string[]
  /** Bones the gaze controller found (左目/右目/両目/頭), cached the same way; empty = gaze would be inert. */
  gazeBones: string[]
  /** PMD/PMX material names — the targets of the appearance panel's opacity edits. Cached by the same discovery. */
  materials?: string[]
  /** Custom VMDs merged from their records by `listMotions`; the mount caches measured durations here. */
  motions: StoredMMDMotion[]
  /**
   * Studio vocabulary, kept **out of** the runtime-cached rows: every mount rewrites `morphs`,
   * `resolvedSlots` and `motions`, and motion names also arrive from independent VMD records. Keyed by the
   * slot name / the VMD name the token quotes, so a user's names survive both churn paths.
   */
  slotNotes?: Record<string, MMDAnnotationEntry>
  motionNotes?: Record<string, MMDAnnotationEntry>
  /**
   * A small encoded thumbnail (a short data URL), written by the first mount that rendered this model.
   *
   * The driver makes its own preview (D-8): AIRI never renders a format. Absent until a mount has loaded
   * the model at least once.
   */
  preview?: string
}

const MODEL_PREFIX = 'model.'

/** The infix that separates a model from one of its profiles. `prompt.ts` nests its key under the profile with it. */
const PROFILE_INFIX = '.profile.'

/** `model.{modelId}` — the record itself, and the root of everything else the driver stores for it. */
export const modelRecordKey = (modelId: ModelId) => `${MODEL_PREFIX}${modelId}`
export const modelBytesKey = (modelId: ModelId) => `${modelRecordKey(modelId)}.bytes`
export const modelProfileKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelRecordKey(modelId)}${PROFILE_INFIX}${profileId}`
export const modelMotionPrefix = (modelId: ModelId) => `${modelRecordKey(modelId)}.motion.`
export const motionRecordKey = (modelId: ModelId, motionId: string) => `${modelMotionPrefix(modelId)}${motionId}`
export const motionBytesKey = (modelId: ModelId, motionId: string) => `${motionRecordKey(modelId, motionId)}.bytes`

export async function listModelRecords(storage: HostStorageInterface): Promise<StoredMMD[]> {
  const keys = await storage.keys()
  const models: StoredMMD[] = []
  for (const key of keys) {
    // A record is exactly `model.{id}`; bytes, profiles, prompts and motions are namespaced under it and are not records.
    if (!key.startsWith(MODEL_PREFIX) || key.slice(MODEL_PREFIX.length).includes('.'))
      continue
    const record = await storage.get<StoredMMD>(key)
    if (record && typeof record === 'object' && typeof record.modelId === 'string')
      models.push(record)
  }
  return models.sort((a, b) => b.importedAt - a.importedAt)
}

export async function readModelRecord(storage: HostStorageInterface, modelId: ModelId): Promise<StoredMMD | undefined> {
  return storage.get<StoredMMD>(modelRecordKey(modelId))
}

export async function writeModelRecord(storage: HostStorageInterface, record: StoredMMD): Promise<void> {
  await storage.set(modelRecordKey(record.modelId), record)
}

/**
 * Remove a model and everything namespaced under it — profiles (and their prompts), motion records (and their bytes).
 *
 * The sweep is prefix-based on `model.{id}.` plus the record itself: a hand-written orphan (e.g. a profile of a
 * model whose record was deleted first) dies with the sweep too, which is the honest outcome for an explicit delete.
 */
export async function removeModelRecord(storage: HostStorageInterface, modelId: ModelId): Promise<void> {
  await storage.remove(modelBytesKey(modelId))
  await storage.remove(modelRecordKey(modelId))
  for (const key of await storage.keys()) {
    if (key.startsWith(`${modelRecordKey(modelId)}.`))
      await storage.remove(key)
  }
}

/**
 * The archive, as bytes.
 *
 * Byte-first like live2d and VRM (P3-D32): the port hands back the array IndexedDB stored, so a load is one read.
 * A base64 string record (a hand-restored or older backup) is decoded rather than rejected. The fallback is a
 * read path only.
 */
export async function readModelBytes(storage: HostStorageInterface, modelId: ModelId): Promise<Uint8Array | undefined> {
  const bytes = await storage.getBytes(modelBytesKey(modelId))
  if (bytes)
    return bytes
  const encoded = await storage.get<string>(modelBytesKey(modelId))
  return encoded
    ? base64ToBytes(encoded)
    : undefined
}

export async function writeModelBytes(storage: HostStorageInterface, modelId: ModelId, bytes: Uint8Array): Promise<void> {
  await storage.setBytes(modelBytesKey(modelId), bytes)
}

/**
 * Attach a thumbnail to an existing model, leaving everything else on the record alone (P3-D21).
 *
 * One-field read-modify-write; a missing record is a no-op — the model was removed between the load and the capture.
 */
export async function writeModelPreview(storage: HostStorageInterface, modelId: ModelId, preview: string): Promise<boolean> {
  const record = await readModelRecord(storage, modelId)
  if (!record)
    return false
  await writeModelRecord(storage, { ...record, preview })
  return true
}

/**
 * Cache what the first real load discovered (morphs, resolved slots, gaze bones).
 *
 * Runtime discovery means the catalogue only exists after a mesh has been built; merging it back onto the record
 * is what lets the picker and the prompt inspect answer for an unmounted model on a later session. A missing
 * record is a no-op; an identical catalogue writes nothing.
 */
export async function writeModelCatalogue(
  storage: HostStorageInterface,
  modelId: ModelId,
  discovered: { morphs: StoredMMDMorph[], resolvedSlots: string[], gazeBones: string[], materials?: string[] },
): Promise<boolean> {
  const record = await readModelRecord(storage, modelId)
  if (!record)
    return false
  const same = JSON.stringify([
    record.morphs,
    record.resolvedSlots,
    record.gazeBones,
    record.materials ?? [],
  ])
  === JSON.stringify([
    discovered.morphs,
    discovered.resolvedSlots,
    discovered.gazeBones,
    discovered.materials ?? [],
  ])
  if (same)
    return false
  await writeModelRecord(storage, {
    ...record,
    ...discovered,
  })
  return true
}

// -------------------------------------------------------------------------------------------------
// Custom VMD motions
// -------------------------------------------------------------------------------------------------

export interface StoredMMDMotionRecord {
  motionId: string
  name: string
  byteSize: number
  createdAt: number
  /** Measured by the first mount that plays it; advisory only. */
  durationMs?: number
}

export async function listMotionRecords(storage: HostStorageInterface, modelId: ModelId): Promise<StoredMMDMotionRecord[]> {
  const prefix = modelMotionPrefix(modelId)
  const records: StoredMMDMotionRecord[] = []
  for (const key of await storage.keys()) {
    if (!key.startsWith(prefix) || key.slice(prefix.length).includes('.') || key.endsWith('.bytes'))
      continue
    const record = await storage.get<StoredMMDMotionRecord>(key)
    if (record && typeof record === 'object' && typeof record.motionId === 'string')
      records.push(record)
  }
  return records.sort((a, b) => a.createdAt - b.createdAt)
}

export async function readMotionRecord(storage: HostStorageInterface, modelId: ModelId, motionId: string): Promise<StoredMMDMotionRecord | undefined> {
  return storage.get<StoredMMDMotionRecord>(motionRecordKey(modelId, motionId))
}

export async function writeMotionRecord(storage: HostStorageInterface, modelId: ModelId, record: StoredMMDMotionRecord): Promise<void> {
  await storage.set(motionRecordKey(modelId, record.motionId), record)
}

export async function readMotionBytes(storage: HostStorageInterface, modelId: ModelId, motionId: string): Promise<Uint8Array | undefined> {
  const bytes = await storage.getBytes(motionBytesKey(modelId, motionId))
  if (bytes)
    return bytes
  const encoded = await storage.get<string>(motionBytesKey(modelId, motionId))
  return encoded
    ? base64ToBytes(encoded)
    : undefined
}

export async function writeMotionBytes(storage: HostStorageInterface, modelId: ModelId, motionId: string, bytes: Uint8Array): Promise<void> {
  await storage.setBytes(motionBytesKey(modelId, motionId), bytes)
}

export async function removeMotion(storage: HostStorageInterface, modelId: ModelId, motionId: string): Promise<void> {
  await storage.remove(motionBytesKey(modelId, motionId))
  await storage.remove(motionRecordKey(modelId, motionId))
}

// -------------------------------------------------------------------------------------------------
// Profiles
// -------------------------------------------------------------------------------------------------

export interface StoredMMDProfile {
  profileId: ModelProfileId
  name: string
  /** Driver-defined body; a profile is converted from legacy placement by the driver, never by the host (D-9). */
  body: MMDProfileBody
}

export async function readProfile(storage: HostStorageInterface, modelId: ModelId, profileId: ModelProfileId): Promise<StoredMMDProfile | undefined> {
  return storage.get<StoredMMDProfile>(modelProfileKey(modelId, profileId))
}

export async function writeProfile(storage: HostStorageInterface, modelId: ModelId, profile: StoredMMDProfile): Promise<void> {
  await storage.set(modelProfileKey(modelId, profile.profileId), profile)
}

export async function removeProfile(storage: HostStorageInterface, modelId: ModelId, profileId: ModelProfileId): Promise<void> {
  // A structural change, not a live edit: a mount showing this profile is re-pointed by the next profile cue
  // (P3-D28). The profile's prompt is removed by the provider, which owns that key (prompt.ts).
  await storage.remove(modelProfileKey(modelId, profileId))
}

/** Replace one profile's body, keeping its name; an absent profile answers `undefined` rather than inventing one. */
export async function writeProfileBody(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
  body: MMDProfileBody,
): Promise<StoredMMDProfile | undefined> {
  const existing = await readProfile(storage, modelId, profileId)
  if (!existing)
    return undefined
  const next: StoredMMDProfile = { ...existing, body }
  await writeProfile(storage, modelId, next)
  return next
}

/** The live key for one profile body: the record key plus the member the view draws (P3-D28). */
export const profileBodyLiveKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.body`

/** Publish a profile body to every window now, without touching the backend (P3-D28). */
export function previewProfileBody(
  store: MMDStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  body: MMDProfileBody,
): MMDProfileBody {
  const next = normalizeProfileBody(body)
  store.sharedValue.set(profileBodyLiveKey(modelId, profileId), next)
  return next
}

/** Write the live body into the profile record; `undefined` when nothing was previewed or the profile is gone. */
export async function commitProfileBody(
  store: MMDStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<MMDProfileBody | undefined> {
  const live = store.sharedValue.get<unknown>(profileBodyLiveKey(modelId, profileId))
  if (live === undefined)
    return undefined
  const body = normalizeProfileBody(live)
  const written = await writeProfileBody(store.storage, modelId, profileId, body)
  return written === undefined
    ? undefined
    : body
}

/** The body a mount should draw now: live while a panel is moving it, stored otherwise. */
export async function readProfileBody(
  store: MMDStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<MMDProfileBody | undefined> {
  const live = store.sharedValue.get<unknown>(profileBodyLiveKey(modelId, profileId))
  if (live !== undefined)
    return normalizeProfileBody(live)
  return (await readProfile(store.storage, modelId, profileId))?.body
}

/**
 * Follow one profile body as it is edited, in this window or another (P3-D27).
 *
 * A removal is not delivered: removing the live value means "nothing is editing this profile", and a mount keeps
 * the look it already applied rather than falling back to a default mid-session.
 */
export function watchProfileBody(
  store: MMDStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  handler: (body: MMDProfileBody) => void,
): Unsubscribe {
  return store.sharedValue.watch<unknown>(profileBodyLiveKey(modelId, profileId), (value) => {
    if (value !== undefined)
      handler(normalizeProfileBody(value))
  })
}

/** Delete every byte this driver persisted. `purge` is the only complete deletion path (RFC §5.10). */
export async function purgeAll(storage: HostStorageInterface): Promise<void> {
  for (const key of await storage.keys())
    await storage.remove(key)
}

/**
 * Base64 → bytes, without the call-stack blowup `String.fromCharCode(...bytes)` causes above ~100k entries.
 */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Bytes → base64, chunked for the same reason. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize)
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  return btoa(binary)
}
