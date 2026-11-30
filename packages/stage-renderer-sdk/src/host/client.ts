/**
 * The renderer adapter's client interface to the host's services.
 * Both ends are host code, and there is no transport here: an implementation is handed to the adapter.
 * Failures cross as `{ code, message }`, the parts that survive structured cloning.
 */
import type { CueAck, CueEnvelopeInput, CueSendOptions, CueWithdrawalReport, CueWithdrawalRequest } from '../contract/cues'
import type { ModelPromptPublication } from '../contract/host-services'
import type { DriverInfo, ModelSummary } from '../contract/references'
import type { EntrypointRequest, EntrypointResolution, MountRegistrationResult } from '../contract/registry'
import type {
  ContractFailureCode,
  ContractResult,
  ModelDriverId,
  MountId,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from '../contract/shared'

/** A contract failure with the parts that survive structured cloning. */
export interface ModelDriverFailure {
  code: ContractFailureCode
  message: string
}

/** A renderer's own identity, assigned by the host from the sender so it cannot be forged. */
export interface ModelDriverWindowIdentity {
  windowId: string
}

/** The accepted half of a transaction, as far as the originating renderer is concerned. */
export interface ModelDriverSubmitAck {
  nonce: number
  /** The settlement, when the broker decided it before returning (`NO_TARGET`, or a not-ready drop). */
  settledImmediately?: ContractResult<CueAck>
}

/** What a renderer can read about the host: pulled, never pushed, and rows are a cache rather than a subscription. */
export interface ModelDriverHostState {
  drivers: DriverInfo[]
  rows: Record<ModelDriverId, ModelSummary[]>
  rowsUpdatedAt: Record<ModelDriverId, number>
  /** Declarations the host refused, with the readable reason a driver page shows. */
  rejections: Array<{ driverId: ModelDriverId, message: string }>
  legacyRetention: Record<ModelDriverId, boolean>
  /** Whether the shared background window has been started. Diagnostics only. */
  backgroundWindowStarted: boolean
}

/** One entry request from the host, in the shape this interface carries it. */
export interface ModelDriverEntryRequest {
  requestId: string
  driverId: ModelDriverId
  specifier: string
  surface?: RendererMountSurfaceKind
  purpose?: RendererMountPurpose
}

/** The host's services as the adapter sees them: invokes, pushes and the entry result. */
export interface HostClient {
  identify: () => Promise<ModelDriverWindowIdentity>
  registerMount: (request: { driverId: ModelDriverId, surface: RendererMountSurfaceKind, purpose: RendererMountPurpose }) => Promise<MountRegistrationResult>
  unregisterMount: (request: { mountId: MountId }) => Promise<ContractResult<void>>
  reportReadiness: (request: { mountId: MountId, readiness: RendererMountReadinessState }) => Promise<ContractResult<void>>
  withdrawCues: (request: CueWithdrawalRequest) => Promise<ContractResult<CueWithdrawalReport>>
  resolveEntrypoint: (request: EntrypointRequest) => Promise<ContractResult<EntrypointResolution>>
  hostState: () => Promise<ModelDriverHostState>
  pullRows: (request: { driverId: ModelDriverId }) => Promise<ContractResult<ModelSummary[]>>
  setEnabled: (request: { driverId: ModelDriverId, enabled: boolean }) => Promise<ContractResult<void>>
  submitCue: (request: { envelope: CueEnvelopeInput, options?: CueSendOptions }) => Promise<ContractResult<ModelDriverSubmitAck>>
  /** One driver-protocol message to the manager. Opaque to the host. */
  sendManagerMessage: (payload: { driverId: ModelDriverId, message: unknown }) => Promise<ContractResult<void>>
  /** Hand an arbitrated prompt back to the driver that owns it. */
  deliverPromptResolution: (payload: {
    driverId: ModelDriverId
    publication: ModelPromptPublication
  }) => Promise<ContractResult<{ delivered: number }>>
  /** Answer the entry request the host pushed. */
  sendEntryResult: (payload: { requestId: string, error?: ModelDriverFailure }) => Promise<ContractResult<void>>
  onCueSettled: (handler: (settlement: { nonce: number, result: ContractResult<CueAck> }) => void) => () => void
  onOpenEntry: (handler: (request: ModelDriverEntryRequest) => void) => () => void
  onManagerMessage: (handler: (payload: { driverId: ModelDriverId, message: unknown }) => void) => () => void
  /** A prompt resolution addressed to the one driver that owns it. */
  onPromptResolution: (handler: (payload: { driverId: ModelDriverId, publication: ModelPromptPublication }) => void) => () => void
}
