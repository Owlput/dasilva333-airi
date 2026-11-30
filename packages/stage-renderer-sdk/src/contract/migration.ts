/**
 * Pre-contract data handed to a driver, and the reverse payload that lets a character go back.
 *
 * AIRI is a byte custodian, never an interpreter: every opaque member is written as given.
 */
import type { ModelId } from './model'
import type { ModelDriverId } from './shared'

/** The schema version both payloads carry; AIRI refuses an unknown one. */
export const LEGACY_HANDOVER_SCHEMA_VERSION = 1

/** One file or asset as AIRI collected it; `Uint8Array` so it crosses IPC without a second copy. */
export interface LegacyHandoverFile {
  /** Path or name, as the legacy record had it. A MMD texture keeps its relative path here. */
  name: string
  mimeType?: string
  bytes: Uint8Array
}

/** A companion asset such as an MMD texture map entry, with its own tombstone flag. */
export interface LegacyHandoverAsset extends LegacyHandoverFile {
  /** The legacy key the asset was stored under (AIRI's own name, not a driver's). */
  key: string
  /** The legacy record remembered this asset as deleted; the driver must not resurrect it. */
  deleted?: boolean
}

/** Placement, in AIRI's legacy model space. */
export interface LegacyHandoverPlacement {
  x: number
  y: number
  scale: number
}

/** The legacy label and metadata of one model, from which the host writes its record. */
export interface LegacyHandoverMeta {
  name: string
  nsfw?: boolean
  groups?: string[]
  tags?: string[]
  /** Inputs the legacy catalog filter was built from; the host rebuilds `searchKey` from them. */
  searchKeyInputs?: string[]
}

/** Window-global settings at collection time, plus `selectedModelId` so they attach to the right model. */
export interface LegacyHandoverSettings {
  selectedModelId?: string
  values: Record<string, unknown>
}

/**
 * One model handed to a driver once, under an adapter-minted `modelId`; a repeat MUST be a no-op.
 */
export interface ModelDriverLegacyHandoverEntry {
  schemaVersion: typeof LEGACY_HANDOVER_SCHEMA_VERSION
  driverId: ModelDriverId
  createdAt: number
  /** Fresh, adapter-minted: never the legacy id. */
  modelId: ModelId
  /** Provenance, not identity: what a revert restores `modules.displayModelId` to. */
  legacyModelId: string
  meta: LegacyHandoverMeta
  /** Window-global values at collection time, plus the model they described. */
  settings: LegacyHandoverSettings
  /** Per-model settings, raw and uninterpreted. */
  values?: Record<string, unknown>
  placement?: LegacyHandoverPlacement
  /** Legacy outfits. Converted by the driver, never by the host. */
  outfits?: unknown[]
  /** `acting.modelExpressionPrompt` as it stood at cutover; frozen, never restored. */
  prompt?: string
  /** The model bytes: one file for a single-file format, model plus textures for a package. */
  files?: LegacyHandoverFile[]
  /** A URL/preset model: nothing to copy, and the driver decides whether it can hold one. */
  url?: string
  /** Companion assets carried beside the model bytes. */
  assets?: LegacyHandoverAsset[]
}

/**
 * What the driver did with a handover; `retained: false` means the host writes no migration marker.
 */
export interface ModelDriverLegacyHandoverReport {
  /** The driver kept the payload in its own storage. */
  retained: boolean
  /** Legacy keys or values the driver did not interpret; the host keeps those alive. */
  unused?: string[]
  /** Non-fatal problems worth surfacing; everything not named here was absorbed. */
  warnings?: string[]
}

/** One model's retained legacy entry, handed back for a revert; the mirror of the handover. */
export interface LegacyRestorePayload {
  schemaVersion: typeof LEGACY_HANDOVER_SCHEMA_VERSION
  driverId: ModelDriverId
  /** The model the driver retained this entry for. */
  modelId: ModelId
  /** The identity the legacy record must be recreated under. */
  legacyModelId: string
  meta: LegacyHandoverMeta
  values?: Record<string, unknown>
  placement?: LegacyHandoverPlacement
  outfits?: unknown[]
  prompt?: string
  files?: LegacyHandoverFile[]
  url?: string
  assets?: LegacyHandoverAsset[]
}
