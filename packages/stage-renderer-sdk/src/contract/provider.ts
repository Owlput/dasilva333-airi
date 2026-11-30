/**
 * The provider a model driver implements for the models AIRI references.
 * AIRI imports models, never parts; everything without an Adapter-minted id is the driver's own.
 */
import type { CapabilityVocabulary, ModelCapabilityDescriptor } from './capabilities'
import type { ModelId, ModelProfileId } from './model'
import type {
  ContractResult,
  MaybePromise,
  ModelAuthor,
  ModelDriverId,
  ModelPreview,
} from './shared'

/** The model-facing half of a driver, implemented and held by the plugin. */
export interface ModelProvider {
  /** The driver's stable identity and catalogue key; a display name is `ModelDriverManifest.name`. */
  readonly modelDriverId: ModelDriverId

  /** Probe an input and hand back its importer; a renderer MUST NOT refuse a probe. */
  probe?: (input: ModelProbeInput) => MaybePromise<ContractResult<ModelProbeResult>>

  /** Enumerate this renderer's own model metadata, including rows with no `modelId`. */
  list: (query?: ModelQuery) => MaybePromise<ContractResult<ModelDescriptor[]>>

  /** Drop one model and all it keeps; missing is `ok: true`, referenced is `MODEL_REFERENCED`. */
  remove: (modelId: ModelId) => MaybePromise<ContractResult<void>>

  /** Produce or refresh the thumbnail; `null` means none, `profileId` asks for one profile. */
  preview?: (modelId: ModelId, profileId?: ModelProfileId) => MaybePromise<ContractResult<ModelPreview | null>>

  /** Enumerate a model's live capabilities; requires `capabilityDiscovery` other than `'none'`. */
  modelCapabilities?: (modelId: ModelId) => MaybePromise<ContractResult<ModelCapabilityDescriptor[]>>

  /** Enumerate the ACT tokens this model accepts now; a live, possibly empty, answer. */
  vocabulary?: (modelId: ModelId) => MaybePromise<ContractResult<CapabilityVocabulary>>

  /** Enumerate this model's profiles; an unknown or empty model answers `ok: true` with no rows. */
  listProfiles?: (modelId: ModelId) => MaybePromise<ContractResult<ModelProfileDescriptor[]>>

  /** Store the renderer's state as this profile; `profileId` is AIRI-minted, no mount required. */
  saveProfile?: (modelId: ModelId, profileId: ModelProfileId, options: ModelProfileSaveOptions) => MaybePromise<ContractResult<ModelProfileDescriptor>>

  /** Drop one profile; missing is `ok: true`, referenced is `PROFILE_REFERENCED`. */
  removeProfile?: (modelId: ModelId, profileId: ModelProfileId) => MaybePromise<ContractResult<void>>

  /** Opaque backup bundle for one model; fails `asset-missing` when the model is gone. */
  export?: (modelId: ModelId) => MaybePromise<ContractResult<ModelTransferBundle>>
  /** Restore one bundle produced by `export`. */
  import?: (bundle: ModelTransferBundle) => MaybePromise<ContractResult<ModelDescriptor>>
}

/** One input handed to `probe`. */
export interface ModelProbeInput {
  /** Every file of the input as one set; the driver decides what belongs to what. */
  files: File[]
  /** Names aligned with `files`, when the payload came from a directory pick. */
  fileNames?: string[]
  /** A remote input; mutually exclusive with `files`. */
  url?: string
}

/** The input `confirmImport` receives; absent means no bytes to consume. */
export type ModelImportInput = ModelProbeInput

/** Display metadata for one model inside an import package. */
export interface ModelImportPartMeta {
  /** Driver-native format hint, for display only. */
  format: string
  /** Optional lightweight preview data URL (already encoded); never raw model bytes. */
  previewDataUrl?: string
  /** A name AIRI may pre-fill for the part's default profile. */
  suggestedProfileName?: string
  /** Size in bytes, when the driver knows it. */
  sizeBytes?: number
}

/** One model the probe found inside the input. */
export interface ModelImportPart {
  /** Stable within this probe result; `confirmImport` uses it to address the part. */
  partIndex: number
  name: string
  meta: ModelImportPartMeta
}

/** One model the user chose to import, with the ids the Adapter minted for it. */
export interface ModelImportSelection {
  /** The part this selection imports, as `probe` numbered it. */
  partIndex: number
  /** Adapter-minted id; the renderer MUST persist the asset under it and MUST NOT invent another. */
  modelId: ModelId
  /** Adapter-minted default profile id, always supplied so the model is addressable at once. */
  profileId: ModelProfileId
  /** Override the part's display name. */
  name?: string
}

/** Where a migration-sourced import came from. */
export type ModelImportSource = 'legacy-display-model' | 'legacy-backup' | 'legacy-preset'

/** Migration provenance for a catalogue row; never authorization to overwrite. */
export interface ModelImportMigration {
  source: ModelImportSource
  /** The legacy identity the model came from, for provenance display only. */
  sourceId: string
  /** A hash of the payload, so a retried import can be recognised as the same work. */
  payloadHash: string
}

/** What `confirmImport` commits: the selected parts and the input they came from. */
export interface ModelConfirmOptions {
  /** The models to import in one transaction; the driver MUST commit exactly these, atomically. */
  selections: ModelImportSelection[]
  /** The input the probe read, when the driver still needs its bytes; it may move them. */
  input?: ModelImportInput
  /** Import despite `blockingFindings`, after the user accepts them. */
  force?: boolean
  /** Replace an existing `(modelDriverId, modelId)`; user action only, never migration. */
  overwrite?: boolean
  /** Clear the stored profiles when overwriting; default `false`, keeping the user's profiles. */
  resetProfiles?: boolean
  /** Migration-only provenance; absent for user-initiated imports, and never authorization. */
  migration?: ModelImportMigration
}

/** One selection's outcome in a commit; every selection MUST be settled in order. */
export interface ModelImportCommitEntry {
  /** The selection this entry answers, echoed exactly. */
  selection: ModelImportSelection
  /** This entry's outcome: the stored descriptor, or why this one part could not be committed. */
  result: ContractResult<ModelDescriptor>
}

/** What a commit did, one entry per selection. */
export interface ModelImportCommit {
  entries: ModelImportCommitEntry[]
}

/** What `probe` reports about one input. */
export interface ModelProbeResult {
  /** 0..1: how well this renderer can host the input. */
  confidence: number
  /** Suggested package display name, usually derived from the file name. */
  name?: string
  /** Non-fatal findings worth showing before the user commits. */
  warnings?: string[]
  /** Repairs the renderer would apply on import, described for the user. */
  plannedFixes?: string[]
  /** Why this renderer cannot read the input as-is. */
  blockingFindings?: string[]
  /** Every model the input expands to; the Adapter mints ids for the selected parts. */
  parts: ModelImportPart[]
  /** Import the selected parts under the Adapter-minted ids, one entry per selection. */
  confirmImport: (options: ModelConfirmOptions) => MaybePromise<ContractResult<ModelImportCommit>>
}

/** What the host asks a provider to enumerate; a provider answers only when `modelDriverId` is its own. */
export interface ModelQuery {
  modelDriverId?: ModelDriverId
  nameContains?: string
  limit?: number
  offset?: number
}

/** One model a renderer enumerates; `meta` is opaque and MUST NOT be validated. */
export interface ModelDescriptor {
  /** The driver that owns this model. */
  modelDriverId: ModelDriverId
  /** The Adapter-minted identity; absent makes the model `builtin`, not referenceable. */
  modelId?: ModelId
  /** A suggested name AIRI may override, or fall back to. */
  name: string
  /** When the model was imported, in epoch milliseconds. */
  importedAt: number
  /** Who made it, cached so attribution survives the driver being unavailable. */
  author?: ModelAuthor
  /** Advisory size, computed by the renderer; it may be an estimate. */
  byteSize?: number
  /** The thumbnail AIRI stores; absent is not an error, and `preview()` then produces or refreshes it. */
  preview?: ModelPreview
  /** Renderer-specific extras, opaque to AIRI, which MUST NOT interpret it. */
  meta?: unknown
}

/** A profile as the renderer describes it; `name` is only a suggestion. */
export interface ModelProfileDescriptor {
  profileId: ModelProfileId
  /** A suggested name AIRI may override; follow the i18n rule of `ModelDriverPanelDeclaration.label`. */
  name: string
  /** Renderer-owned extras for the composition rules, opaque to AIRI. */
  meta?: unknown
}

/** How `saveProfile` treats an existing profile. */
export enum ModelProfileSaveMode {
  /** Create it, or replace an existing profile's content with the current state. */
  UPSERT = 'upsert',
  /** Create it only when absent; an existing profile is returned untouched. */
  CREATE_IF_NOT_EXISTS = 'create-if-not-exists',
}

/** Options for `saveProfile`. */
export interface ModelProfileSaveOptions {
  /** Required with no default: `upsert` overwrites state the user may have spent time on. */
  mode: ModelProfileSaveMode
  /** Initial profile name, same meaning as `ModelProfileDescriptor.name`; ignored if it exists. */
  name?: string
}

/** A model packaged for off-device storage; `descriptor.modelId` preserves its identity. */
export interface ModelTransferBundle {
  descriptor: ModelDescriptor
  payload: Blob
}
