/**
 * The Spine driver's own storage layout, inside the namespace the host gives it.
 *
 * Keys are relative; the adapter adds the driver's prefix (`airi-driver.{id}.`) so this module never learns
 * where the data physically lives (plan §4.6). Same discipline as the VRM/MMD drivers — `.` separators (P3-D24,
 * unstorage folds `/` into `:`), byte-first records (P3-D32), the prompt key declared beside its reader.
 *
 * ```text
 * model.{modelId}                    StoredSpine — name, size, profiles, the discovered catalogue
 * model.{modelId}.bytes              the ZIP archive, raw bytes (the user's archive, stored verbatim — D5)
 * model.{modelId}.profile.{id}       a profile body (variant + skin + placement + idle, JSON-safe)
 * ```
 *
 * There is **no motion-bytes layer** unlike MMD: a Spine skeleton carries its own animations, so an import is
 * one archive and nothing else — no companion rows, no per-model VMD records. The `variants[]` the ZIP holds
 * are cached on the record at import; the *runtime* catalogue (animations, skins, resolved emotions) lands
 * after the first load, exactly like MMD's morphs.
 */
import type { HostStorageInterface, ModelId, ModelProfileId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { SpineProfileBody } from './profile'
import type { SpineStore } from './settings'
import type { SpineVariantLayout } from './spine/layout'
import type { SpineModel0 } from './spine/model0'

import { normalizeProfileBody } from './profile'

export interface StoredSpineAnimation {
  name: string
  /** Measured by a mount that listed it; advisory only (skeleton data knows, the cache may be older). */
  durationMs?: number
}

/**
 * One Studio annotation, keyed by a stable name in `StoredSpine.emotionNotes` / `animationNotes`.
 *
 * The fields mean what they mean in the other drivers: `label` is the human-facing display name,
 * `description` a note for the human alone, `callName` the name published inside ACT tokens (the raw key stays
 * resolvable forever — see `./annotations`), `promptNote` what the model reads, falling back to `description`.
 */
export interface SpineAnnotationEntry {
  label?: string
  description?: string
  callName?: string
  promptNote?: string
}

export interface StoredSpine extends SpineVariantRowHolder {
  modelId: ModelId
  name: string
  authorName?: string
  importedAt: number
  /** Byte size of the stored archive. Reported as the row's advisory `byteSize`. */
  byteSize: number
  /**
   * `major.minor` of the exporting editor, detected from the primary variant's skeleton at import. Selects the
   * runtime; `DEFAULT_SPINE_VERSION` covers undetectable skeletons (the legacy fallback).
   */
  spineVersion: string
  /**
   * The `model0.json` sidecar of the primary variant, when present: scale_factor is honoured at load,
   * hit-area/motion names are recorded for the capabilities panel — the tactile engine is deferred (manifest).
   */
  model0?: SpineModel0
  profiles: Array<{ profileId: ModelProfileId, name: string }>
  /**
   * Animation names + durations of the **last-loaded variant**, cached by the first mount that loaded it
   * (CapabilityDiscoveryMode.RUNTIME: the probe never parses a skeleton). Empty until a load happens.
   */
  animations: StoredSpineAnimation[]
  /** Skin names of the last-loaded variant, same caching rule. */
  skins: string[]
  /** Emotion keys that actually resolved to animations on the last load; the prompt's expression vocabulary. */
  resolvedEmotions: string[]
  /**
   * Studio vocabulary, kept **out of** the runtime-cached rows: `writeModelCatalogue` replaces `animations` and
   * `resolvedEmotions` on every load, and a user's names must survive that. Keyed by the emotion key /
   * skeleton animation name.
   */
  emotionNotes?: Record<string, SpineAnnotationEntry>
  animationNotes?: Record<string, SpineAnnotationEntry>
  /**
   * A small encoded thumbnail (a short data URL), written by the first mount that rendered this model (D-8).
   */
  preview?: string
}

/** Split so the import-time variant rows can be built without the runtime caches. */
export interface SpineVariantRowHolder {
  variants: SpineVariantLayout[]
}

const MODEL_PREFIX = 'model.'
const PROFILE_INFIX = '.profile.'

export const modelRecordKey = (modelId: ModelId) => `${MODEL_PREFIX}${modelId}`
export const modelBytesKey = (modelId: ModelId) => `${modelRecordKey(modelId)}.bytes`
export const modelProfileKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelRecordKey(modelId)}${PROFILE_INFIX}${profileId}`

export async function listModelRecords(storage: HostStorageInterface): Promise<StoredSpine[]> {
  const keys = await storage.keys()
  const models: StoredSpine[] = []
  for (const key of keys) {
    // A record is exactly `model.{id}`; bytes and profiles are namespaced under it and are not records.
    if (!key.startsWith(MODEL_PREFIX) || key.slice(MODEL_PREFIX.length).includes('.'))
      continue
    const record = await storage.get<StoredSpine>(key)
    if (record && typeof record === 'object' && typeof record.modelId === 'string')
      models.push(record)
  }
  return models.sort((a, b) => b.importedAt - a.importedAt)
}

export async function readModelRecord(storage: HostStorageInterface, modelId: ModelId): Promise<StoredSpine | undefined> {
  return storage.get<StoredSpine>(modelRecordKey(modelId))
}

export async function writeModelRecord(storage: HostStorageInterface, record: StoredSpine): Promise<void> {
  await storage.set(modelRecordKey(record.modelId), record)
}

/**
 * Remove a model and everything namespaced under it — profiles and their prompts included.
 *
 * Prefix sweep like the other drivers; an orphan profile of an already-deleted record dies with it, which is
 * the honest outcome for an explicit delete.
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
 * Byte-first (P3-D32); a base64 string record from a hand-restored backup is decoded, never rejected.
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

/** Attach a thumbnail to an existing model, leaving everything else alone (P3-D21). */
export async function writeModelPreview(storage: HostStorageInterface, modelId: ModelId, preview: string): Promise<boolean> {
  const record = await readModelRecord(storage, modelId)
  if (!record)
    return false
  await writeModelRecord(storage, { ...record, preview })
  return true
}

/**
 * Cache what the first real load discovered, for the variant that was loaded.
 *
 * Animation and skin names only exist once a runtime has parsed the skeleton; merging them back lets the
 * picker/prompt answer for an unmounted model later. The rows are **per-variant**: switching variants reloads
 * and re-caches, so a multi-outfit ZIP shows the vocabulary of whatever is on screen. Missing record = no-op;
 * an identical catalogue writes nothing.
 */
export async function writeModelCatalogue(
  storage: HostStorageInterface,
  modelId: ModelId,
  discovered: { animations: StoredSpineAnimation[], skins: string[], resolvedEmotions: string[] },
): Promise<boolean> {
  const record = await readModelRecord(storage, modelId)
  if (!record)
    return false
  const same = JSON.stringify([record.animations, record.skins, record.resolvedEmotions])
    === JSON.stringify([discovered.animations, discovered.skins, discovered.resolvedEmotions])
  if (same)
    return false
  await writeModelRecord(storage, {
    ...record,
    ...discovered,
  })
  return true
}

// -------------------------------------------------------------------------------------------------
// Profiles
// -------------------------------------------------------------------------------------------------

export interface StoredSpineProfile {
  profileId: ModelProfileId
  name: string
  /** Driver-defined body; converted from legacy placement by the driver, never by the host (D-9). */
  body: SpineProfileBody
}

export async function readProfile(storage: HostStorageInterface, modelId: ModelId, profileId: ModelProfileId): Promise<StoredSpineProfile | undefined> {
  return storage.get<StoredSpineProfile>(modelProfileKey(modelId, profileId))
}

export async function writeProfile(storage: HostStorageInterface, modelId: ModelId, profile: StoredSpineProfile): Promise<void> {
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
  body: SpineProfileBody,
): Promise<StoredSpineProfile | undefined> {
  const existing = await readProfile(storage, modelId, profileId)
  if (!existing)
    return undefined
  const next: StoredSpineProfile = { ...existing, body }
  await writeProfile(storage, modelId, next)
  return next
}

/** The live key for one profile body: the record key plus the member the view draws (P3-D28). */
export const profileBodyLiveKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.body`

/** Publish a profile body to every window now, without touching the backend (P3-D28). */
export function previewProfileBody(
  store: SpineStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  body: SpineProfileBody,
): SpineProfileBody {
  const next = normalizeProfileBody(body)
  store.sharedValue.set(profileBodyLiveKey(modelId, profileId), next)
  return next
}

/** Write the live body into the profile record; `undefined` when nothing was previewed or the profile is gone. */
export async function commitProfileBody(
  store: SpineStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<SpineProfileBody | undefined> {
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
  store: SpineStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<SpineProfileBody | undefined> {
  const live = store.sharedValue.get<unknown>(profileBodyLiveKey(modelId, profileId))
  if (live !== undefined)
    return normalizeProfileBody(live)
  return (await readProfile(store.storage, modelId, profileId))?.body
}

/**
 * Follow one profile body as it is edited, in this window or another (P3-D27).
 *
 * A removal is not delivered: removing the live value means "nothing is editing this profile", and a mount
 * keeps the look it already applied rather than falling back to a default mid-session.
 */
export function watchProfileBody(
  store: SpineStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  handler: (body: SpineProfileBody) => void,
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
