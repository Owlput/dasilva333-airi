/**
 * The records AIRI keeps about referenced models and profiles, readable without a driver.
 */
import type { ModelId, ModelProfileId } from './model'
import type { ModelAuthor, ModelDriverId, ModelPreview } from './shared'

/** The annotation AIRI owns about a model or profile: name, thumbnail, author and grouping. */
export interface HostAnnotationFields {
  displayName: string
  /** The thumbnail AIRI stores, stamped with AIRI's own `updatedAt`. */
  preview?: ModelPreview & { updatedAt: number }
  /** Who made the model, cached so attribution survives the driver being unavailable. */
  author?: ModelAuthor
  /** The user's free-text note, stored and displayed but never interpreted, and not part of `searchKey`. */
  note?: string
  nsfw?: boolean
  groups?: string[]
  tags?: string[]
  /** Lowercased name+tags+groups, used by the catalog filter. */
  searchKey?: string
}

/** AIRI's record about one named model, free of renderer-specific fields and of the legacy id. */
export interface HostNamedModelRecord extends HostAnnotationFields {
  modelId: ModelId
  importedAt: number
  /** The driver that currently serves the asset, when bound. */
  modelDriverId?: ModelDriverId
  /** The driver the user or a card expects; it survives the driver being disabled. */
  modelDriverHint?: ModelDriverId
}

/** AIRI's record about one model profile; its content is the renderer's. */
export interface HostModelProfileRecord extends HostAnnotationFields {
  profileId: ModelProfileId
  /** The model this profile belongs to. */
  modelId: ModelId
  /** When AIRI first stored this profile. */
  createdAt: number
  /** The driver that currently serves it, when bound. */
  modelDriverId?: ModelDriverId
}

/** Which model and profile a character shows; a reference, and no binding is a normal state. */
export interface CharacterModelBinding {
  modelDriverId: ModelDriverId
  modelId: ModelId
  profileId: ModelProfileId
  /** Host clock, milliseconds, when AIRI stored this binding. */
  boundAt: number
}

/** A payload the user has not confirmed; it has no ids, so it cannot construct a `LoadCue`. */
export interface PendingModelPayload {
  /** AIRI's own key for the retained bytes. */
  payloadId: string
  /** Which driver the user was importing with, when the payload predates the import. */
  modelDriverHint?: ModelDriverId
  /** A provenance label only, never an identity and never adopted as `modelId`. */
  legacyModelId?: string
  /** A name the user recognises; required, because an unnamed payload is unlistable. */
  displayName: string
  /** Host clock, milliseconds. */
  createdAt: number
  /** Size of the retained bytes, for the storage summary. */
  byteSize?: number
}

/** One lightweight model row; a row exists only for an imported model. */
export interface ModelSummary {
  modelDriverId: ModelDriverId
  modelId: ModelId
  profileId: ModelProfileId
  /** The model's name, as its driver reports it. */
  name: string
  /** The profile's name, when the row is for a profile other than the default one. */
  profileName?: string
  /** A small encoded thumbnail or none, sized for a list row rather than a preview pane. */
  preview?: string
  /** Who made it; cached with the row so attribution survives the driver being unavailable. */
  author?: ModelAuthor
  /** Advisory size for a storage summary, possibly an estimate. */
  byteSize?: number
  importedAt?: number
}

/** Where a driver stands as AIRI sees it, from the registry, the enabled flag and activation. */
export enum DriverStatus {
  ENABLED = 'enabled',
  DISABLED = 'disabled',
  /** A card references it, but no manifest is registered. */
  NOT_INSTALLED = 'not-installed',
  /** Registered and enabled, but activation failed. */
  ERROR = 'error',
}

/** One driver as a settings page or a fallback view needs it. */
export interface DriverInfo {
  driverId: ModelDriverId
  /** Display name from the manifest; the id when no manifest is registered. */
  name: string
  version?: string
  status: DriverStatus
  /** Whether a `ModelDriverManager` is registered, which is distinct from `status`. */
  hasManager: boolean
}

/** Why a character's model cannot be shown right now; these do not change a model's `ModelState`. */
export enum UnavailableModelReason {
  /** The binding names a driver no manifest is registered for. */
  DRIVER_UNKNOWN = 'driver-unknown',
  /** The driver exists and the user turned it off. */
  DRIVER_DISABLED = 'driver-disabled',
  /** The driver exists and is enabled, but failed to activate or errored while serving. */
  DRIVER_ERROR = 'driver-error',
  /** The driver is fine and no longer holds this model: deleted, or never restored. */
  MODEL_MISSING = 'model-missing',
  /** The model resolves and the named profile does not; the one error, not a missing referent. */
  PROFILE_MISSING = 'profile-missing',
  /** The mount itself failed to render the model. */
  RUNTIME_ERROR = 'runtime-error',
}

/** What resolving a character's binding produced; `reason` is absent only when the binding renders. */
export type BindingAvailability
  = | { available: true }
    | { available: false, reason: UnavailableModelReason }

/** What AIRI knows about one character binding when it decides whether the model can render. */
export interface BindingAvailabilityInput {
  /** The driver's status, or `'absent'` when the binding names a driver AIRI has no manifest for. */
  driver: DriverStatus | 'absent'
  /** AIRI holds a `HostNamedModelRecord`; `undefined` means unasked, only `false` means gone. */
  modelRecordPresent?: boolean
  /** AIRI holds a `HostModelProfileRecord` for the binding's `profileId`. `undefined` as above. */
  profileRecordPresent?: boolean
  /** What a mount reported; `ASSET_MISSING` becomes `MODEL_MISSING` and is the verdict. */
  reportedFailure?: UnavailableModelReason
}

/** Map the facts to one reason: driver, report, model, profile; `undefined` is not `false`. */
export function classifyBindingAvailability(input: BindingAvailabilityInput): BindingAvailability {
  // Order matters: each step explains strictly more than the one after it.
  switch (input.driver) {
    case 'absent':
      return { available: false, reason: UnavailableModelReason.DRIVER_UNKNOWN }
    case DriverStatus.NOT_INSTALLED:
      return { available: false, reason: UnavailableModelReason.DRIVER_UNKNOWN }
    case DriverStatus.DISABLED:
      return { available: false, reason: UnavailableModelReason.DRIVER_DISABLED }
    case DriverStatus.ERROR:
      return { available: false, reason: UnavailableModelReason.DRIVER_ERROR }
    case DriverStatus.ENABLED:
      break
  }

  if (input.reportedFailure)
    return { available: false, reason: input.reportedFailure }

  if (input.modelRecordPresent === false)
    return { available: false, reason: UnavailableModelReason.MODEL_MISSING }

  if (input.profileRecordPresent === false)
    return { available: false, reason: UnavailableModelReason.PROFILE_MISSING }

  return { available: true }
}
