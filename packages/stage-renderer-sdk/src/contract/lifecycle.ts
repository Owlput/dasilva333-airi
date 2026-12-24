import type {
  ModelDriverImportReport,
  ModelDriverTransferBundle,
} from './components'
/**
 * Model driver activation: the runtime object in a renderer window and the manager/registries in main.
 */
import type { CueAck, CueEnvelope, CueWithdrawalReport, CueWithdrawalRequest } from './cues'
import type { HostServices } from './host-services'
import type { ModelDriverCapabilities, ModelDriverManifest } from './manifest'
import type {
  LegacyRestorePayload,
  ModelDriverLegacyHandoverEntry,
  ModelDriverLegacyHandoverReport,
} from './migration'
import type { CharacterId, ModelId, ModelProfileId } from './model'
import type { SpeechAnalyzerRegistration } from './plugin-port'
import type { ModelProvider } from './provider'
import type { DriverInfo, ModelSummary } from './references'
import type { EntrypointRequest, EntrypointResolution, RegistryHandle } from './registry'
import type { RendererMountDisposeStrategy, RendererMountHitArea } from './renderer-mount'
import type {
  ContractResult,
  MaybePromise,
  ModelDriverId,
  MountId,
  RendererMountPoint,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
  Unsubscribe,
} from './shared'

/** Which mounts a manager-level query or command selects; every field is an AND filter. */
export interface MountSelection {
  /** Which host surface the viewport sits on. */
  surface?: RendererMountSurfaceKind
  /** What the mount is for. */
  purpose?: RendererMountPurpose
  /** Narrow to the mounts showing one model. */
  modelId?: ModelId
  /** Narrow to the mounts serving one character. */
  characterId?: CharacterId
}

/** One viewport question a window that did not create the mount may ask; the driver resolves it. */
export type MountQuery
  = | { kind: 'readiness' }
    | { kind: 'occupiesPoint', point: RendererMountPoint }
    | { kind: 'hitTest', point: RendererMountPoint }

/** One mount's answer; one entry per mount the selection matched. */
export type MountQueryAnswer
  = | { kind: 'readiness', mountId: MountId, readiness: RendererMountReadinessState }
    | { kind: 'occupiesPoint', mountId: MountId, occupies: boolean }
    | { kind: 'hitTest', mountId: MountId, area: RendererMountHitArea | null }

/** One command that tears something down or stops it, addressed the same way as a query. */
export type MountCommand
  = | { kind: 'stopAll' }
    | { kind: 'dispose', strategy: RendererMountDisposeStrategy }

/** Acknowledgement that a command reached one mount. */
export interface MountCommandAnswer {
  mountId: MountId
}

/** The object a driver exposes in one renderer window; cues go through the mount. */
export interface ModelDriverRuntime {
  /** The declaration this runtime was created from. */
  readonly manifest: ModelDriverManifest

  /** The one provider instance; the host MUST NOT call it before `activate` succeeds. */
  readonly provider: ModelProvider

  /** Called once when the host enables this driver in this window; it MUST NOT mount anything on stage. */
  activate: (services: HostServices) => Promise<ContractResult<ModelDriverActivationReport>>

  /** Called when disabled or unloaded; MUST release services and storage handles. */
  deactivate?: () => Promise<void>

  /** What this renderer can do under current resources; main cannot produce this answer. */
  rendererCapabilities: () => MaybePromise<ContractResult<ModelDriverCapabilities>>

  /** Package the driver's entire state into one opaque bundle, advertised as `driverTransfer`. */
  export?: () => MaybePromise<ContractResult<ModelDriverTransferBundle>>

  /** Apply one complete bundle from `export`, never a patch; the host re-reads the catalogue. */
  import?: (bundle: ModelDriverTransferBundle) => MaybePromise<ContractResult<ModelDriverImportReport>>

  /** Delete every byte this driver persisted; referenced models/profiles are refused first. */
  purge?: () => MaybePromise<ContractResult<void>>

  /** Retain one model's pre-contract entry, idempotently; the later import consumes it by reference. */
  migrate?: (
    entry: ModelDriverLegacyHandoverEntry,
  ) => MaybePromise<ContractResult<ModelDriverLegacyHandoverReport>>

  /** Hand back one model's retained legacy entry, or refuse with a reason when none exists. */
  restoreLegacy?: (
    modelId: ModelId,
  ) => MaybePromise<ContractResult<LegacyRestorePayload>>
}

/** The driver's main-process half, kept by the Registry for a driver it cannot run. */
export interface ModelDriverManager {
  /** The driver this manager serves. */
  readonly modelDriverId: ModelDriverId

  /** Imported models as one row per profile; `ok: false` is not empty, and MUST bound with `TIMEOUT`. */
  listModels: () => Promise<ContractResult<ModelSummary[]>>

  /** Name the module implementing one entry kind; `null` means the driver ships none. */
  resolveEntrypoint: (request: EntrypointRequest) => Promise<ContractResult<EntrypointResolution>>

  /** Deliver a transaction to its matched mounts; the manager combines outcomes, `NO_TARGET` if none. */
  deliver: (envelope: CueEnvelope) => MaybePromise<ContractResult<CueAck>>

  /** Withdraw work within this driver, one result per target the request named or selected. */
  withdraw: (request: CueWithdrawalRequest) => MaybePromise<ContractResult<CueWithdrawalReport>>

  /** A nudge to pull the model list again; the row cache is written from a successful pull. */
  onModelsChanged: (handler: () => void) => Unsubscribe

  /** The driver's own speech analyzer; `null` means the host's default. */
  resolveSpeechAnalyzer?: () => MaybePromise<ContractResult<SpeechAnalyzerRegistration | null>>

  /** Answer one question about the mounts a selection matches; an empty answer is success, not a failure. */
  queryMount: (selection: MountSelection, query: MountQuery) => Promise<ContractResult<MountQueryAnswer[]>>

  /** Send one command to the mounts a selection matches; empty when nothing matched. */
  commandMount: (selection: MountSelection, command: MountCommand) => Promise<ContractResult<MountCommandAnswer[]>>
}

/** What activation could not set up, so the host can explain it before the first model load. */
export interface ModelDriverActivationReport {
  missingRequirements?: string[]
  warnings?: string[]
}

/** The host's renderer-window registry: live runtimes and the enabled flag. */
export interface ModelDriverHostRegistry {
  /** The ids of every known driver. */
  list: () => ModelDriverId[]
  /** Whether the host has enabled this driver. */
  isEnabled: (modelDriverId: ModelDriverId) => boolean
  /** The live runtime, present only in the window that activated it. */
  get: (modelDriverId: ModelDriverId) => ModelDriverRuntime | undefined
  /** Fired when a driver is enabled, disabled, installed or updated. */
  // TODO: pass in the change detail.
  onChange: (handler: () => void) => Unsubscribe
}

/** One live renderer mount. */
export interface RendererMountDescriptor {
  /** Issued by the registry and never reused; a duplicate is rejected and a renderer cannot supply one. */
  mountId: MountId
  /** The driver that owns the mount. */
  modelDriverId: ModelDriverId
  /** The model currently on this mount, when one is loaded. */
  modelId?: ModelId
  /** The character this mount serves, when it serves one. */
  characterId?: CharacterId
  /** The profile the mount currently shows, when one is loaded. */
  profileId?: ModelProfileId
  /** Which host surface the viewport sits on; a label, not a routing key. */
  surface: RendererMountSurfaceKind
  /** What this mount is for; `surface` and `purpose` together identify one. */
  purpose: RendererMountPurpose
  /** The host window that owns the mount, so the broker can reject a forged ack. */
  windowId: string
  /** The mount's current readiness state. */
  readiness: RendererMountReadinessState
  /** Host clock, milliseconds; updated on every descriptor change. */
  updatedAt: number
}

/** Query for `findBy`; every field is an AND filter. */
export interface RendererMountQuery {
  surface?: RendererMountSurfaceKind
  purpose?: RendererMountPurpose
  windowId?: string
  modelId?: ModelId
  modelDriverId?: ModelDriverId
  characterId?: CharacterId
}

/** The host's mount registry; creation is `registerMount`, and mounts share no state. */
export interface ModelDriverMountRegistry {
  /** Patch readiness/model/profile/character. `mountId` and `windowId` are immutable. */
  update: (
    mountId: MountId,
    patch: Partial<Omit<RendererMountDescriptor, 'mountId' | 'windowId' | 'updatedAt'>>,
  ) => Promise<ContractResult<RendererMountDescriptor>>
  /** Idempotent: removing an already-removed mount is a successful no-op. */
  unregister: (mountId: MountId) => Promise<ContractResult<void>>
  /** Every live mount. */
  list: () => Promise<RendererMountDescriptor[]>
  /** All mounts matching every given filter. */
  findBy: (query: RendererMountQuery) => Promise<RendererMountDescriptor[]>
  /** Fires with the complete new list whenever a descriptor is added, changed or removed. */
  onChanged: (handler: (mounts: RendererMountDescriptor[]) => void) => Unsubscribe
}

/** The registry's per-driver entry: the static declaration plus AIRI's own enabled flag. */
export interface ModelDriverRegistration {
  manifest: ModelDriverManifest
  manager: ModelDriverManager
  info: DriverInfo
}

/**
 * Read-only host values exposed to a driver plugin under the names its plugin manifest
 * declares. The plugin platform owns the values and the declaration check; the driver
 * SDK only forwards this record-scoped container during manager creation.
 */
export interface ModelDriverDependencies {
  get: <T = unknown>(name: string) => T | undefined
  require: <T = unknown>(name: string) => T
  has: (name: string) => boolean
}

/** The shape a driver's `entry.manager` module exports; `createManager` runs once per driver. */
export type ModelDriverManagerFactory = (
  handle: RegistryHandle,
  dependencies?: ModelDriverDependencies,
) => MaybePromise<ModelDriverManager>
