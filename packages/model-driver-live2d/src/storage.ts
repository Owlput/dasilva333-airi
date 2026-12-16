/**
 * The Live2D driver's own storage layout, inside the namespace the host gives it.
 *
 * Keys are relative; the adapter adds the driver's prefix (`airi-driver.{id}.`) on the way in and strips it on the
 * way out, so this module never learns where the data physically lives (plan §4.6, `host/storage.ts`).
 *
 * ```text
 * model.{modelId}                  StoredLive2DModel — name, byte size, profiles, parsed capability catalog
 * model.{modelId}.bytes            the `.zip` the user imported, as raw bytes (see the note below)
 * model.{modelId}.profile.{id}     a profile body (JSON-safe, driver-defined)
 * ```
 *
 * **Why `.` and not `/`.** The window's storage is `unstorage` over IndexedDB, and `unstorage` normalizes every
 * `/` (and `\`) in a key to `:`. A `/`-separated layout therefore comes back as a different string than the one
 * that went in — `model.{id}.profile.{pid}` would return as `model:{id}:profile:{pid}` — and a prefix scan has to
 * undo that conversion before it can recognize its own keys. `.` is not in `unstorage`'s separator set, so a dotted
 * key round-trips verbatim, and the driver's namespaces are readable in devtools. The host's own record space
 * (`model-drivers.…`, `host/core/keys.ts`) follows the same rule; this is the layout of one driver's namespace.
 *
 * The prompt's own key (`model.{modelId}.profile.{profileId}.prompt`) is declared in `prompt.ts`, beside the code
 * that reads and writes it.
 *
 * **Why the bytes key is not base64 (P3-D32).** A model archive is the one value here that is not JSON, and the port's
 * `set` serializes: a `Uint8Array` would arrive as `{ "0": 12, "1": 34, … }` — corrupted, silently. The first version
 * of this driver therefore base64'd it, which cost ~33% on disk and, on every load, a stored string plus the
 * `atob` binary string plus the copied `Uint8Array` — two full-size allocations on the thread that then unzips and
 * parses the model. The contract now carries `getBytes`/`setBytes` for exactly this, and the app's port implements
 * them over `unstorage`'s raw pair, so IndexedDB stores the array natively (Amendment 4). `readModelBytes` still
 * decodes a base64 string when it finds one, because a model imported before the change is still a valid record.
 */
import type { HostStorageInterface, ModelId, ModelProfileId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { Live2DProfileBody } from './profile'
import type { Live2DStore } from './settings'

import { normalizeProfileBody } from './profile'

export interface StoredLive2DExpression {
  /** Stable across sessions: the expression's `Name` from the model's settings, or the file basename. */
  key: string
  /** Human-facing name, edited in the Studio. Always shown; never sent to the model. */
  label: string
  /** A human-facing note for the Studio UI; what `promptNote` falls back to when the driver publishes one. */
  description?: string
  /**
   * The name the published ACT token quotes, when it differs from `key`.
   *
   * `key` stays resolvable forever (old prompts and cards quote it); the alias only adds a second name, and a
   * cue addressed by either lands on the same expression (see `annotations.ts`).
   */
  callName?: string
  /** The description the model reads beside the token; falls back to `description`. */
  promptNote?: string
  /** The `.exp3.json` path inside the archive, when the settings file named one. */
  file?: string
  /** What setting this expression sets, read from that file at import (the Studio's "how it works"). */
  params?: Array<{ id: string, value: number }>
}

/** The name a published token quotes for this expression: the user's alias when there is one. */
export function expressionTokenName(expression: StoredLive2DExpression): string {
  return expression.callName ?? expression.key
}

export interface StoredLive2DMotion {
  /** Stable across sessions: `group#index`. */
  key: string
  group: string
  index: number
  /**
   * A human name written in the Studio panel; absent means the model's own `group #index`.
   *
   * The rename never touches `key`: an ACT token quotes the key, so a renamed model would orphan every
   * card that cues it. The label is display and prompt vocabulary only (see `prompt.ts`).
   */
  label?: string
  /** Human-facing note for the Studio UI; `promptNote`'s fallback. */
  description?: string
  /** The name the published ACT token quotes, when it differs from `key`. `key` stays resolvable. */
  callName?: string
  /** The description the model reads beside the token; falls back to `description`. */
  promptNote?: string
  /** The `.motion3.json` path from the settings file. */
  file?: string
  /** The settings file's own playback facts, kept verbatim where present. */
  loop?: boolean
  priority?: number
  sound?: string
  fadeInTime?: number
  fadeOutTime?: number
}

/** What a motion is called where a user or a prompt reads it: the Studio's name, or the file's own. */
export function motionDisplayName(motion: StoredLive2DMotion): string {
  return motion.label ?? `${motion.group} #${motion.index}`
}

/** The name a published token quotes for this motion: the user's alias when there is one. */
export function motionTokenName(motion: StoredLive2DMotion): string {
  return motion.callName ?? motion.key
}

export interface StoredLive2DModel {
  modelId: ModelId
  name: string
  authorName?: string
  importedAt: number
  /** Compressed size of the imported zip. Reported as the row's advisory `byteSize`. */
  byteSize: number
  /** The model settings path inside the zip, when the archive had one. */
  settingsFile: string | null
  profiles: Array<{ profileId: ModelProfileId, name: string }>
  expressions: StoredLive2DExpression[]
  motions: StoredLive2DMotion[]
  hitAreas: string[]
  /**
   * A small encoded thumbnail (a short data URL), written by the first mount that rendered this model.
   *
   * The driver makes its own preview (D-8): AIRI never renders a format, and a row is allowed to be a reference
   * without one. Absent until a mount has loaded the model at least once.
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

export async function listModelRecords(storage: HostStorageInterface): Promise<StoredLive2DModel[]> {
  const keys = await storage.keys()
  const models: StoredLive2DModel[] = []
  for (const key of keys) {
    // A record is exactly `model.{id}`; bytes, profiles and prompts are namespaced under it and are not records.
    if (!key.startsWith(MODEL_PREFIX) || key.slice(MODEL_PREFIX.length).includes('.'))
      continue
    const record = await storage.get<StoredLive2DModel>(key)
    if (record && typeof record === 'object' && typeof record.modelId === 'string')
      models.push(record)
  }
  return models.sort((a, b) => b.importedAt - a.importedAt)
}

export async function readModelRecord(storage: HostStorageInterface, modelId: ModelId): Promise<StoredLive2DModel | undefined> {
  return storage.get<StoredLive2DModel>(modelRecordKey(modelId))
}

export async function writeModelRecord(storage: HostStorageInterface, record: StoredLive2DModel): Promise<void> {
  await storage.set(modelRecordKey(record.modelId), record)
}

export async function removeModelRecord(storage: HostStorageInterface, modelId: ModelId): Promise<void> {
  await storage.remove(modelBytesKey(modelId))
  await storage.remove(modelRecordKey(modelId))
  // Profiles (and their prompts) do not outlive their model, so remove every key namespaced under it too.
  for (const key of await storage.keys()) {
    if (key.startsWith(`${modelRecordKey(modelId)}${PROFILE_INFIX}`))
      await storage.remove(key)
  }
}

/**
 * The model's archive, as bytes.
 *
 * Byte-first: the port hands back the array IndexedDB stored, so a load is one read. A record written before the
 * byte pair existed holds a base64 string, which `getBytes` refuses (it answers `undefined` rather than a string
 * cast to bytes) — so the fallback below decodes it, and the next import writes bytes. The fallback is a read path
 * only: writing both forms would double every archive on disk, which is the cost this change removes.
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
 * Attach a thumbnail to an existing model, leaving everything else on the record alone.
 *
 * Deliberately a read-modify-write of one field rather than a second record: the record is the driver's description of
 * the model, and a preview that rewrote the catalogue (or created a record for a model that is gone) would be a second
 * source of truth. A missing record is a no-op — the model was removed between the load and the capture.
 */
export async function writeModelPreview(storage: HostStorageInterface, modelId: ModelId, preview: string): Promise<boolean> {
  const record = await readModelRecord(storage, modelId)
  if (!record)
    return false
  await writeModelRecord(storage, { ...record, preview })
  return true
}

export interface StoredLive2DProfile {
  profileId: ModelProfileId
  name: string
  /** Driver-defined body; a profile is converted from legacy outfits by the driver, never by the host (D-9). */
  body: Live2DProfileBody
}

export async function readProfile(storage: HostStorageInterface, modelId: ModelId, profileId: ModelProfileId): Promise<StoredLive2DProfile | undefined> {
  return storage.get<StoredLive2DProfile>(modelProfileKey(modelId, profileId))
}

export async function writeProfile(storage: HostStorageInterface, modelId: ModelId, profile: StoredLive2DProfile): Promise<void> {
  await storage.set(modelProfileKey(modelId, profile.profileId), profile)
}

export async function removeProfile(storage: HostStorageInterface, modelId: ModelId, profileId: ModelProfileId): Promise<void> {
  // A structural change, not a live edit: a mount showing this profile is re-pointed by the next profile cue, so
  // nothing is published on the live channel for it (P3-D28).
  await storage.remove(modelProfileKey(modelId, profileId))
}

/**
 * Write one profile's body, keeping its name.
 *
 * The body is replaced wholesale: it is a small, complete value, and merging a partial write into a stored one
 * would leave a member the UI can no longer clear. Absent profile answers `undefined` rather than inventing one.
 */
export async function writeProfileBody(
  storage: HostStorageInterface,
  modelId: ModelId,
  profileId: ModelProfileId,
  body: Live2DProfileBody,
): Promise<StoredLive2DProfile | undefined> {
  const existing = await readProfile(storage, modelId, profileId)
  if (!existing)
    return undefined
  const next: StoredLive2DProfile = { ...existing, body }
  await writeProfile(storage, modelId, next)
  return next
}

/**
 * The live key for one profile body: the record key plus the member the view draws.
 *
 * Derived from `modelProfileKey` so the two can never name different profiles. The shared port carries the body, not
 * the record: the name belongs to the record and changes on a different cadence, and the view draws only the body
 * (P3-D28).
 */
export const profileBodyLiveKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.body`

/**
 * Publish a profile body to every window now, without touching the backend.
 *
 * An appearance slider fires `input` on every pointer move; this is what the mount in any window follows, and it is
 * why a drag does not become an IndexedDB transaction per pixel. `commitProfileBody` writes the record when the user
 * saves (P3-D29).
 */
export function previewProfileBody(
  store: Live2DStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  body: Live2DProfileBody,
): Live2DProfileBody {
  const next = normalizeProfileBody(body)
  store.sharedValue.set(profileBodyLiveKey(modelId, profileId), next)
  return next
}

/**
 * Write the live body into the profile record, answering the body that was written.
 *
 * `undefined` when nothing was previewed or the profile is gone — a commit is the end of an edit, and it must not
 * turn a read into a write or resurrect a removed profile. The caller gets the body back rather than a boolean so it
 * can adopt exactly what the record now holds instead of assuming its own copy won.
 */
export async function commitProfileBody(
  store: Live2DStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<Live2DProfileBody | undefined> {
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
  store: Live2DStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<Live2DProfileBody | undefined> {
  const live = store.sharedValue.get<unknown>(profileBodyLiveKey(modelId, profileId))
  if (live !== undefined)
    return normalizeProfileBody(live)
  return (await readProfile(store.storage, modelId, profileId))?.body
}

/**
 * Follow one profile body as it is edited, in this window or another.
 *
 * A removal is not delivered: removing the live value means "nothing is editing this profile", and a mount keeps the
 * look it already applied rather than falling back to a default mid-session.
 */
export function watchProfileBody(
  store: Live2DStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  handler: (body: Live2DProfileBody) => void,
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
