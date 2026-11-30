/** Vocabulary shared by both sides of the model driver contract. */
import type { CharacterId, ModelId, ModelProfileId } from './model'

/** Stable identity of a model driver, e.g. `ai.moeru.airi.stage.live2d`. Provided by the driver. */
export type ModelDriverId = string

/** Identity of one live renderer mount, issued by the host registry and never constructed by a renderer. */
export type MountId = string

/** Cancels a subscription previously registered with the host. */
export type Unsubscribe = () => void

/** A value or a promise of it. */
export type MaybePromise<T> = T | Promise<T>

/** Monotonic counter minted by the host's cue broker; never reused across mounts. */
export type OperationNonce = number

/** The contract revision; only `major` and `minor` decide compatibility. */
export interface ModelDriverContractVersion {
  major: number
  minor: number
  patch: number
}

/** The contract revision this package defines; any other 0.x minor is refused. */
export const MODEL_DRIVER_CONTRACT_VERSION: ModelDriverContractVersion = { major: 0, minor: 1, patch: 0 }

/** Readiness of one renderer mount, reported through its `state-change` emit. */
export enum RendererMountReadinessState {
  /** Nothing is mounted. */
  UNMOUNTED = 'unmounted',
  /** The renderer is being mounted (initializing). */
  MOUNTING = 'mounting',
  /** There is no model mounted and the mount is ready to load one. */
  READY_FOR_MODEL = 'ready-for-model',
  /** A model is being loaded. */
  LOADING_MODEL = 'loading-model',
  /** A model is loaded successfully. */
  MODEL_LOADED = 'model-loaded',
  /** A model cannot be loaded because of the model itself. */
  MODEL_ERROR = 'model-error',
  /** An error occurred because of the mount itself. */
  MOUNT_ERROR = 'mount-error',
}

/** The declared readiness transitions; a redundant report of the current state is accepted. */
export const READINESS_TRANSITIONS: Readonly<
  Record<RendererMountReadinessState, readonly RendererMountReadinessState[]>
> = {
  [RendererMountReadinessState.UNMOUNTED]: [
    RendererMountReadinessState.MOUNTING,
  ],
  [RendererMountReadinessState.MOUNTING]: [
    RendererMountReadinessState.READY_FOR_MODEL,
    RendererMountReadinessState.MOUNT_ERROR,
    RendererMountReadinessState.UNMOUNTED,
  ],
  [RendererMountReadinessState.READY_FOR_MODEL]: [
    RendererMountReadinessState.LOADING_MODEL,
    RendererMountReadinessState.MOUNT_ERROR,
    RendererMountReadinessState.UNMOUNTED,
  ],
  [RendererMountReadinessState.LOADING_MODEL]: [
    RendererMountReadinessState.MODEL_LOADED,
    RendererMountReadinessState.MODEL_ERROR,
    RendererMountReadinessState.READY_FOR_MODEL,
    RendererMountReadinessState.MOUNT_ERROR,
    RendererMountReadinessState.UNMOUNTED,
  ],
  [RendererMountReadinessState.MODEL_LOADED]: [
    RendererMountReadinessState.LOADING_MODEL,
    RendererMountReadinessState.READY_FOR_MODEL,
    RendererMountReadinessState.MODEL_ERROR,
    RendererMountReadinessState.MOUNT_ERROR,
    RendererMountReadinessState.UNMOUNTED,
  ],
  [RendererMountReadinessState.MODEL_ERROR]: [
    RendererMountReadinessState.LOADING_MODEL,
    RendererMountReadinessState.READY_FOR_MODEL,
    RendererMountReadinessState.UNMOUNTED,
  ],
  [RendererMountReadinessState.MOUNT_ERROR]: [
    RendererMountReadinessState.MOUNTING,
    RendererMountReadinessState.UNMOUNTED,
  ],
}

/** Whether a mount in this state can accept a cue: `READY_FOR_MODEL` or `MODEL_LOADED`. */
export function isReady(state: RendererMountReadinessState): boolean {
  return state === RendererMountReadinessState.READY_FOR_MODEL
    || state === RendererMountReadinessState.MODEL_LOADED
}

/** Whether `from` may report `to`; a redundant report of the same state is allowed. */
export function isReadinessTransitionAllowed(
  from: RendererMountReadinessState,
  to: RendererMountReadinessState,
): boolean {
  return from === to || READINESS_TRANSITIONS[from].includes(to)
}

/** Why a contract call failed. */
export enum ContractFailureCode {
  /** The renderer cannot read this input at all. */
  UNSUPPORTED_INPUT = 'unsupported-input',
  /** The package is structurally invalid; `details` should carry the findings. */
  INVALID_PACKAGE = 'invalid-package',
  /** The referenced asset is gone from the renderer's own storage. */
  ASSET_MISSING = 'asset-missing',
  /** The asset exists but failed to load or parse (moc3, glTF, skel, pmx...). */
  ASSET_CORRUPT = 'asset-corrupt',
  /** The driver is disabled, uninstalled or failed to activate; reported by the host. */
  DRIVER_UNAVAILABLE = 'driver-unavailable',
  /** A host service the renderer requires was not provided at activation. */
  HOST_SERVICE_MISSING = 'host-service-missing',
  /** The import would replace a model that already exists under the same id. */
  MODEL_ID_CONFLICT = 'model-id-conflict',
  /** The host refuses to remove a model a character still binds; evidence in `references`. */
  MODEL_REFERENCED = 'model-referenced',
  /** The host refuses to remove a profile a character still binds; evidence in `references`. */
  PROFILE_REFERENCED = 'profile-referenced',
  /** The binding names a profile that does not resolve; unlike a missing model, this is an error. */
  PROFILE_MISSING = 'profile-missing',
  /** The renderer could not encode its canvas for a `CaptureCue`. */
  CAPTURE_FAILED = 'capture-failed',
  /** The operation did not settle before the broker's deadline. */
  TIMEOUT = 'timeout',
  /** The envelope is not routable: a non-persistent `load`/`reset`/`caption`, or no target. */
  INVALID_ENVELOPE = 'invalid-envelope',
  /** The manager named an entry the adapter cannot import, or named none. */
  INVALID_ENTRYPOINT = 'invalid-entrypoint',
  /** The work was abandoned and nothing replaced it; a renderer must not report this as superseded. */
  ABORTED = 'aborted',
  /** Withdrawn before it started, so it never ran; distinct from `aborted`. */
  CANCELLED = 'cancelled',
  /** The window that received the transaction went away; the host settles what it holds. */
  WINDOW_GONE = 'window-gone',
  /** The driver was built against a contract revision this host cannot speak. */
  CONTRACT_VERSION_MISMATCH = 'contract-version-mismatch',
  /** An unexpected failure inside the renderer, with nothing more specific to report. */
  INTERNAL = 'internal',
}

/** Evidence that something still references the record a removal would delete. */
export interface HostReferenceEvidence {
  characterId: CharacterId
  characterName?: string
  modelId?: ModelId
  profileId?: ModelProfileId
}

/** The error branch of a `ContractResult`. */
export interface ContractFailure {
  code: ContractFailureCode
  message: string
  /** Renderer-specific evidence (validator findings, parser output). Opaque to AIRI. */
  details?: unknown
  /** The error this failure came from, when there was one. Opaque to AIRI, carried for diagnostics. */
  cause?: unknown
  /** Who still references the record; present only on `MODEL_REFERENCED` / `PROFILE_REFERENCED`. */
  references?: HostReferenceEvidence[]
  /** A hint, not a policy: whether repeating the operation might succeed; absent means no opinion. */
  retryable?: boolean
}

/** Result of a contract call that can fail; the error branch means attempted and could not fulfill. */
export type ContractResult<T>
  = | { ok: true, value: T }
    | { ok: false, error: ContractFailure }

/** Which host surface a mount lives on; a label, not a routing key. */
export enum RendererMountSurfaceKind {
  /** The live stage. */
  STAGE = 'stage',
  /** A settings or card-editor preview. */
  PREVIEW = 'preview',
  /** The standalone acting window. */
  ACTING = 'acting',
  /** The rehearsal room. */
  REHEARSAL = 'rehearsal',
}

/** Why a mount exists; separate from its surface. */
export enum RendererMountPurpose {
  /** The live stage the user sees; several may exist at once. */
  STAGE = 'stage',
  /** The standalone acting window. */
  ACTING = 'acting',
  /** The stage embedded in the chat workspace. */
  CHAT = 'chat',
  /** The rehearsal room's sandbox. */
  REHEARSAL = 'rehearsal',
  /** A settings/card-editor preview: never the live stage, never persisted. */
  PREVIEW = 'preview',
}

/** A point in the mount's drawing box, in CSS pixels from its top-left; it may fall outside the box. */
export interface RendererMountPoint {
  x: number
  y: number
}

/** A model's stored thumbnail; a renderer produces one and AIRI keeps a copy. */
export interface ModelPreview {
  blob: Blob
  /** Intrinsic pixel size, so a catalog can lay a row out before the image decodes. */
  width?: number
  height?: number
}

/** Who made a model, stored with the model. */
export interface ModelAuthor {
  /** Display name, as the author or the model's source presents it. */
  name: string
  /** Avatar shown next to the name; optional. */
  icon?: ModelPreview
  /** Author or source page. A link AIRI may offer, never something it fetches. */
  url?: string
}
