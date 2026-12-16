/**
 * The VRM driver's own storage layout, inside the namespace the host gives it.
 *
 * Keys are relative; the adapter adds the driver's prefix (`airi-driver.{id}.`) on the way in and strips it on the
 * way out, so this module never learns where the data physically lives (plan §4.6, `host/storage.ts`).
 *
 * ```text
 * model.{modelId}                    StoredVRMModel — name, byte size, profiles, parsed capability catalogue
 * model.{modelId}.bytes              the imported `.vrm`/`.glb`, as raw bytes (P3-D32: setBytes, not base64)
 * model.{modelId}.profile.{id}       a profile body (JSON-safe, driver-defined)
 * model.{modelId}.vrma.{vrmaId}      one custom VRMA record (name, size, createdAt)
 * model.{modelId}.vrma.{vrmaId}.bytes the custom animation file itself
 * ```
 *
 * **Why `.` and not `/`.** The window's storage is `unstorage` over IndexedDB, and `unstorage` normalizes every
 * `/` (and `\`) in a key to `:` — a `/`-separated layout comes back as a different string than the one that went
 * in, and a prefix scan has to undo that conversion. `.` round-trips verbatim (P3-D24). The prompt's own key
 * (`model.{modelId}.profile.{profileId}.prompt`) is declared in `prompt.ts`, beside the code that reads it.
 *
 * Custom VRMAs are namespaced **under the model** rather than globally: a VRMA retargets against one rig's bone
 * naming and its duration/translation matter per model, and the per-model prefix means deleting a model takes
 * its animations with it in the same sweep (and `model_1` never prefixes `model_10` because every leaf key ends
 * in a name segment, never the bare id).
 */
import type { HostStorageInterface, ModelId, ModelProfileId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

import type { VRMProfileBody } from './profile'
import type { VRMStore } from './settings'

import { normalizeProfileBody } from './profile'

export interface StoredVRMExpression {
  /** Stable across sessions: the expression name from the file (VRM 0.x group name, VRMC_vrm key, or morph target). */
  key: string
  label: string
  /** Studio annotation: what it looks like, written for the human reader; never sent to the model. */
  description?: string
  /** Studio annotation: the name published in ACT tokens. The `key` stays resolvable forever (see `./annotations`). */
  callName?: string
  /** Studio annotation: what the model reads beside the token; the prompt falls back to `description`. */
  promptNote?: string
}

export interface StoredVRMAnimation {
  /** Stable across sessions: `clip#{index}` for a built-in glTF animation, `vrma.{vrmaId}` for a custom VRMA. */
  key: string
  label: string
  source: 'clip' | 'vrma'
  /** Index into the gltf.animations array for clips; unused for custom files. */
  clipIndex?: number
  /** Set when a mount has played the clip and measured it; advisory only. */
  durationMs?: number
  /** Studio annotation fields; see `StoredVRMExpression`. The published name is `callName ?? label`. */
  description?: string
  callName?: string
  promptNote?: string
}

export interface StoredVRM {
  modelId: ModelId
  name: string
  authorName?: string
  importedAt: number
  /** Byte size of the imported file. Reported as the row's advisory `byteSize`. */
  byteSize: number
  profiles: Array<{ profileId: ModelProfileId, name: string }>
  expressions: StoredVRMExpression[]
  /** Built-in clips parsed at import; custom VRMAs are separate records merged by `listAnimations`. */
  animations: StoredVRMAnimation[]
  /** Mesh (node) names the user can toggle — the outfit surface, filtered at import. */
  meshes: string[]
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
export const modelVrmaPrefix = (modelId: ModelId) => `${modelRecordKey(modelId)}.vrma.`
export const vrmaRecordKey = (modelId: ModelId, vrmaId: string) => `${modelVrmaPrefix(modelId)}${vrmaId}`
export const vrmaBytesKey = (modelId: ModelId, vrmaId: string) => `${vrmaRecordKey(modelId, vrmaId)}.bytes`

export async function listModelRecords(storage: HostStorageInterface): Promise<StoredVRM[]> {
  const keys = await storage.keys()
  const models: StoredVRM[] = []
  for (const key of keys) {
    // A record is exactly `model.{id}`; bytes, profiles, prompts and VRMAs are namespaced under it and are not records.
    if (!key.startsWith(MODEL_PREFIX) || key.slice(MODEL_PREFIX.length).includes('.'))
      continue
    const record = await storage.get<StoredVRM>(key)
    if (record && typeof record === 'object' && typeof record.modelId === 'string')
      models.push(record)
  }
  return models.sort((a, b) => b.importedAt - a.importedAt)
}

export async function readModelRecord(storage: HostStorageInterface, modelId: ModelId): Promise<StoredVRM | undefined> {
  return storage.get<StoredVRM>(modelRecordKey(modelId))
}

export async function writeModelRecord(storage: HostStorageInterface, record: StoredVRM): Promise<void> {
  await storage.set(modelRecordKey(record.modelId), record)
}

/**
 * Remove a model and everything namespaced under it — profiles (and their prompts), VRMA records (and their bytes).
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
 * The model file, as bytes.
 *
 * Byte-first like live2d (P3-D32): the port hands back the array IndexedDB stored, so a load is one read. A base64
 * string record (a hand-restored or older backup) is decoded rather than rejected. The fallback is a read path only.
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

// -------------------------------------------------------------------------------------------------
// Custom VRMAs
// -------------------------------------------------------------------------------------------------

export interface StoredVRMA {
  vrmaId: string
  name: string
  byteSize: number
  createdAt: number
  /** Measured by the first mount that played it; advisory only. */
  durationMs?: number
  /** Studio annotation fields (`StoredVRMExpression` has the definitions). `name` itself stays the registration handle. */
  label?: string
  description?: string
  callName?: string
  promptNote?: string
}

export async function listVrmaRecords(storage: HostStorageInterface, modelId: ModelId): Promise<StoredVRMA[]> {
  const prefix = modelVrmaPrefix(modelId)
  const records: StoredVRMA[] = []
  for (const key of await storage.keys()) {
    if (!key.startsWith(prefix) || key.slice(prefix.length).includes('.') || key.endsWith('.bytes'))
      continue
    const record = await storage.get<StoredVRMA>(key)
    if (record && typeof record === 'object' && typeof record.vrmaId === 'string')
      records.push(record)
  }
  return records.sort((a, b) => a.createdAt - b.createdAt)
}

export async function readVrmaRecord(storage: HostStorageInterface, modelId: ModelId, vrmaId: string): Promise<StoredVRMA | undefined> {
  return storage.get<StoredVRMA>(vrmaRecordKey(modelId, vrmaId))
}

export async function writeVrmaRecord(storage: HostStorageInterface, modelId: ModelId, record: StoredVRMA): Promise<void> {
  await storage.set(vrmaRecordKey(modelId, record.vrmaId), record)
}

export async function readVrmaBytes(storage: HostStorageInterface, modelId: ModelId, vrmaId: string): Promise<Uint8Array | undefined> {
  const bytes = await storage.getBytes(vrmaBytesKey(modelId, vrmaId))
  if (bytes)
    return bytes
  const encoded = await storage.get<string>(vrmaBytesKey(modelId, vrmaId))
  return encoded
    ? base64ToBytes(encoded)
    : undefined
}

export async function writeVrmaBytes(storage: HostStorageInterface, modelId: ModelId, vrmaId: string, bytes: Uint8Array): Promise<void> {
  await storage.setBytes(vrmaBytesKey(modelId, vrmaId), bytes)
}

export async function removeVrma(storage: HostStorageInterface, modelId: ModelId, vrmaId: string): Promise<void> {
  await storage.remove(vrmaBytesKey(modelId, vrmaId))
  await storage.remove(vrmaRecordKey(modelId, vrmaId))
}

// -------------------------------------------------------------------------------------------------
// Profiles
// -------------------------------------------------------------------------------------------------

export interface StoredVRMProfile {
  profileId: ModelProfileId
  name: string
  /** Driver-defined body; a profile is converted from legacy outfits by the driver, never by the host (D-9). */
  body: VRMProfileBody
}

export async function readProfile(storage: HostStorageInterface, modelId: ModelId, profileId: ModelProfileId): Promise<StoredVRMProfile | undefined> {
  return storage.get<StoredVRMProfile>(modelProfileKey(modelId, profileId))
}

export async function writeProfile(storage: HostStorageInterface, modelId: ModelId, profile: StoredVRMProfile): Promise<void> {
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
  body: VRMProfileBody,
): Promise<StoredVRMProfile | undefined> {
  const existing = await readProfile(storage, modelId, profileId)
  if (!existing)
    return undefined
  const next: StoredVRMProfile = { ...existing, body }
  await writeProfile(storage, modelId, next)
  return next
}

/** The live key for one profile body: the record key plus the member the view draws (P3-D28). */
export const profileBodyLiveKey = (modelId: ModelId, profileId: ModelProfileId) => `${modelProfileKey(modelId, profileId)}.body`

/** Publish a profile body to every window now, without touching the backend (P3-D28). */
export function previewProfileBody(
  store: VRMStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  body: VRMProfileBody,
): VRMProfileBody {
  const next = normalizeProfileBody(body)
  store.sharedValue.set(profileBodyLiveKey(modelId, profileId), next)
  return next
}

/** Write the live body into the profile record; `undefined` when nothing was previewed or the profile is gone. */
export async function commitProfileBody(
  store: VRMStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<VRMProfileBody | undefined> {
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
  store: VRMStore,
  modelId: ModelId,
  profileId: ModelProfileId,
): Promise<VRMProfileBody | undefined> {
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
  store: VRMStore,
  modelId: ModelId,
  profileId: ModelProfileId,
  handler: (body: VRMProfileBody) => void,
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
