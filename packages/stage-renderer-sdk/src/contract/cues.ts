/**
 * Runtime cues: what AIRI asks the avatar to do while it is on stage.
 * The sender must not assume cue order; per-slot outcomes are aligned by index.
 */
import type { ModelId, ModelProfileId } from './model'
import type {
  ContractResult,
  MaybePromise,
  ModelDriverId,
  OperationNonce,
  RendererMountPoint,
  RendererMountPurpose,
  RendererMountSurfaceKind,
  Unsubscribe,
} from './shared'

/** The compile-time cue vocabulary; `ACT` carries a runtime-known token. */
export enum CueKind {
  /** Load a model by its ID. */
  LOAD = 'load',
  /** Perform the action identified by an ACT token. */
  ACT = 'act',
  /** Change expression. */
  EXPRESSION = 'expression',
  /** Play animation */
  MOTION = 'motion',
  /** Apply a visual effect. */
  EFFECT = 'effect',
  /** Apply a renderer-managed profile by its id. */
  PROFILE = 'profile',
  /** Temporarily override where the model is looking at. */
  GAZE = 'gaze',
  /** Move the camera to a specific POI. */
  VIEW = 'view',
  /** Render a caption. */
  CAPTION = 'caption',
  /** Reset to a default state. */
  RESET = 'reset',
  /** Capture the current frame on the canvas. */
  CAPTURE = 'capture',
}

/** The cue kinds a driver may declare it accepts; `load` is excluded. */
export type OptionalCueKind = Exclude<CueKind, CueKind.LOAD>

/** Where a cue came from. */
export enum CueSource {
  /** A person at the stage. */
  USER = 'user',
  /** The agent. */
  AGENT = 'agent',
  /** A character card. */
  CARD = 'card',
  /** The renderer itself. */
  RENDERER = 'renderer',
  /** The host. */
  HOST = 'host',
  /** An external client. */
  EXTERNAL = 'external',
}

/**
 * Where a transaction applies: a required driver, and an AND filter of surface and purpose. It may
 * match several mounts.
 */
export interface CueTarget {
  modelDriverId: ModelDriverId
  surface?: RendererMountSurfaceKind
  purpose?: RendererMountPurpose
}

/** One transaction, applied together; the sender must not assume order, and cues are not a continuous stream. */
export interface CueEnvelope<C extends Cue = Cue> {
  /** Applied together, so a multi-part change is never half-applied. */
  cues: C[]
  source: CueSource
  /** Whether these cues replace existing ones. */
  override: boolean
  /**
   * `false` = apply transiently and never save. Default `true`; `load`/`reset`/`caption` refuse it.
   */
  persistent?: boolean
  nonce: OperationNonce
  /** Epoch milliseconds, so late deliveries can be discarded by age. */
  at: number
  /** Where this transaction applies. Required: a transaction with no target is unroutable. */
  target: CueTarget
}

/** An envelope as a caller hands it in: `at` and `nonce` are the bus's. */
export type CueEnvelopeInput<C extends Cue = Cue>
  = Omit<CueEnvelope<C>, 'at' | 'nonce'> & { nonce?: OperationNonce }

/** Why a cue was not handled: a refusal, never a failure. */
export enum CueRejection {
  /** The renderer does not accept this cue kind. */
  UNSUPPORTED_CUE = 'unsupported-cue',
  /** The renderer has no such expression, motion, point of interest or profile. */
  UNKNOWN_KEY = 'unknown-key',
  /** Still loading. */
  RENDERER_NOT_READY = 'renderer-not-ready',
  /** No model is mounted. */
  NO_MODEL = 'no-model',
  /** Ignored by policy: paused, hidden, reduced motion, or a preview mode. */
  SUPPRESSED_BY_MODE = 'suppressed-by-mode',
  /** A newer transaction for the same mount made this one moot; it is not a failure. */
  SUPERSEDED = 'superseded',
  /** The renderer is busy with other work. */
  BUSY = 'busy',
  /** Nothing matched the target; a settled success with `handled: false`. */
  NO_TARGET = 'no-target',
}

/** The encoded canvas a `CaptureCue` resolves to; the renderer chooses the format. */
export interface CaptureResult {
  kind: CueKind.CAPTURE
  mime: string
  /** Encoded bytes: an `ArrayBuffer` or a view of one; a `Blob` cannot cross IPC. */
  data: ArrayBuffer
  width: number
  height: number
}

/** The payload of an applied cue; `{ kind }` alone when it carries no data. */
export type CueResult = CaptureResult | {
  [K in Exclude<CueKind, CueKind.CAPTURE>]: { kind: K }
}[Exclude<CueKind, CueKind.CAPTURE>]

/** A settled cue that was applied. */
export interface CueResolved {
  status: 'resolved'
  value: CueResult
  /** Driver debug text; never parsed, never shown as an error. */
  message?: string
}

/** A settled cue that was not applied: a refusal, not an exception. */
export interface CueRejected {
  status: 'rejected'
  reason: CueRejection
  /** Debug text the driver attached, for a refusal the reason alone does not explain. */
  message?: string
}

/** One cue's settled outcome. */
export type CueOutcome = CueResolved | CueRejected

/** The answer to one transaction: one settled outcome per cue, and the driver that answered. */
export interface CueAck {
  /** Echo of the envelope's `nonce`, to match an answer to its transaction. */
  nonce: OperationNonce
  /** The driver that answered; the manager fills it from the driver it delivered for. */
  modelDriverId: ModelDriverId
  /** The mount that answered; not an address, only a process-crossing check. */
  mountId?: string
  /** Index-aligned with `cues`: exactly one settled outcome per cue. */
  results: CueOutcome[]
  /** `results.every(result => result.status === 'resolved')`. */
  handled: boolean
  /** Driver-level debug note about the transaction; never parsed, never an error. */
  message?: string
}

/** A transaction the broker accepted but has not settled. */
export interface CueTransactionReceipt {
  /** The correlation value the broker minted for this transaction. */
  nonce: OperationNonce
  /** Resolves when the outcome is decided; the host settles it if the receiver vanishes. */
  settled: Promise<ContractResult<CueAck>>
}

/** Options for one send. */
export interface CueSendOptions {
  /** Drop when the target is not ready; default `false`, and still an `ok: true` send. */
  dropIfNotReady?: boolean
  /** Host-side deadline in milliseconds; expiry is `TIMEOUT` and a later ack is discarded. */
  timeoutMs?: number
}

/** The cue transport: in-process, `BroadcastChannel`, or IPC. */
export interface CueChannel {
  /** Send one transaction; acceptance is immediate and settlement is `receipt.settled`. */
  send: (envelope: CueEnvelopeInput, options?: CueSendOptions) => Promise<ContractResult<CueTransactionReceipt>>
  /** Observe transactions crossing the bus; observers only. */
  subscribe: (handler: CueSink) => Unsubscribe
}

/** A sink that applies transactions; one per mount. */
export interface CueSink {
  /** Apply one transaction and report per-slot outcomes; the ack must echo `envelope.nonce`. */
  handle: (envelope: CueEnvelope) => MaybePromise<ContractResult<CueAck>>
}

/** Where a transaction is in its life; `COMPLETE`, `CANCELLED`, `ABORTED` and `ERROR` are terminal. */
export enum CueTransactionState {
  /** The broker has accepted it and it has not reached the receiver. */
  SUBMITTED = 'submitted',
  /** The receiver holds it and has not started it. */
  QUEUED = 'queued',
  /** The receiver is performing it. */
  RUNNING = 'running',
  /** It finished and its acknowledgement is settled. */
  COMPLETE = 'complete',
  /** It was withdrawn before it started and will not be performed. */
  CANCELLED = 'cancelled',
  /** It started and was stopped before it finished. */
  ABORTED = 'aborted',
  /** It did not succeed: it broke, or its deadline passed. */
  ERROR = 'error',
}

/** Whether a state cannot change again. */
export function isTerminalTransactionState(state: CueTransactionState): boolean {
  return state === CueTransactionState.COMPLETE
    || state === CueTransactionState.CANCELLED
    || state === CueTransactionState.ABORTED
    || state === CueTransactionState.ERROR
}

/** The six requests that withdraw work. */
export enum CueWithdrawalKind {
  /** Withdraw transactions that have not started. Refused for one already running. */
  CANCEL = 'cancel',
  /** Withdraw any non-terminal transaction; the receiver decides on a running one. */
  ABORT = 'abort',
  /** Withdraw the receiver's newest transaction that has not started. */
  POP = 'pop',
  /** Withdraw every transaction of that receiver that has not started. */
  POP_ALL = 'pop-all',
  /** Withdraw the running transaction. */
  ABORT_CURRENT = 'abort-current',
  /** Withdraw every non-terminal transaction of that receiver. */
  DUMP = 'dump',
}

/** How one withdrawal target ended up. */
export enum CueWithdrawalOutcome {
  /** It had not started and will not be performed. */
  CANCELLED = 'cancelled',
  /** A running transaction was asked to stop; it settles `aborted` or with its own outcome. */
  REQUESTED = 'requested',
  /** `cancel` was refused because the transaction had already started. It continues. */
  RUNNING = 'running',
  /** The transaction was already terminal; reported as it settled. */
  SETTLED = 'settled',
  /** No record of that correlation value. */
  UNKNOWN = 'unknown',
  /** A surface/purpose target matched nothing. */
  EMPTY = 'empty',
}

/** One target of a withdrawal request, and what happened to it. */
export interface CueWithdrawalTargetResult {
  /** The correlation value, when the request or the selection named one. */
  nonce?: OperationNonce
  outcome: CueWithdrawalOutcome
  /** The state observed when the request was applied, when the broker still knew it. */
  state?: CueTransactionState
}

/** One withdrawal request: one driver, and exactly one of `nonces` or `address`. */
export interface CueWithdrawalRequest {
  kind: CueWithdrawalKind
  /** The driver this request addresses. Required: the request is routed to one manager. */
  modelDriverId: ModelDriverId
  /** Correlations to withdraw. Mutually exclusive with `address`. */
  nonces?: OperationNonce[]
  /** A selection inside the driver. Mutually exclusive with `nonces`. */
  address?: {
    surface?: RendererMountSurfaceKind
    purpose?: RendererMountPurpose
  }
}

/** What a withdrawal request did. */
export interface CueWithdrawalReport {
  kind: CueWithdrawalKind
  /** One entry per target the request named or selected. */
  results: CueWithdrawalTargetResult[]
  /** How many targets were affected, even when `results` was capped. */
  count: number
  /** `results` was capped by `CUE_WITHDRAWAL_LIMITS.maxReportEntries`. */
  truncated?: boolean
}

/** The host's bounds on one withdrawal request; a request outside them is malformed. */
export const CUE_WITHDRAWAL_LIMITS = {
  maxNoncesPerRequest: 64,
  maxReportEntries: 256,
} as const

/** Put one model on this mount; it settles at `MODEL_LOADED`, and the renderer must always settle. */
export interface LoadCue {
  kind: CueKind.LOAD
  /** The model to show, by AIRI's own id. */
  modelId: ModelId
  /** The profile to show it in, if any. */
  profileId?: ModelProfileId
}

/** Run one ACT token verbatim; its vocabulary belongs to the renderer. */
export interface ActCue {
  kind: CueKind.ACT
  actToken: string
  meta?: Record<string, unknown>
}

/** Address one expression unit by the id the renderer listed. */
export interface ExpressionCue {
  kind: CueKind.EXPRESSION
  key: string
  /** Normalized 0..1; the renderer maps to its own weight range. */
  value?: number
  /** How long to hold it before returning to the renderer's saved state. */
  resetAfterMs?: number
}

/** Play a motion by the renderer-native `key` it listed. */
export interface MotionCue {
  kind: CueKind.MOTION
  key: string
  /** `-1` = forever, `1` = once, `n` = n times; absent = the asset's own loop setting. */
  repeat?: number
  crossfadeMs?: number
}

/** Trigger one renderer-listed effect family for an optional duration. */
export interface EffectCue {
  kind: CueKind.EFFECT
  effect: string
  durationMs?: number
}

/** Switch to a renderer-managed profile by id; AIRI must not decompose it. */
export interface ProfileCue {
  kind: CueKind.PROFILE
  profileId: ModelProfileId
}

/** Which target replaces the live pointer; `POINTER` restores the default. */
export enum GazeMode {
  /** Gaze at rest. */
  NONE = 'none',
  /** Follow the live pointer. */
  POINTER = 'pointer',
  /** Look at the viewer. */
  CAMERA = 'camera',
  /** Look at `point`. */
  TARGET = 'target',
  /** Look at a place in the model the renderer named. */
  POINT_OF_INTEREST = 'pointOfInterest',
}

/** Override the live pointer until another gaze or a `ResetScope.GAZE`. */
export interface GazeCue {
  kind: CueKind.GAZE
  /** `POINTER` follows the pointer; `POINT_OF_INTEREST` requires `pointOfInterestId`. */
  mode: GazeMode
  /** Required when `mode` is `TARGET`; refused as `unknown-key` for a place the renderer never listed. */
  point?: RendererMountPoint
  /** Required when `mode` is `POINT_OF_INTEREST`. */
  pointOfInterestId?: string
}

/** Put the renderer's own camera on a point of interest it named. */
export interface ViewCue {
  kind: CueKind.VIEW
  /** The `key` of one `'pointOfInterest'` descriptor for this model; an unlisted key is `unknown-key`. */
  pointOfInterestId: string
  /** Tightness relative to the renderer's framing: `1` is that framing; absent = `1`. */
  distance?: number
}

/** Text the renderer shows, with optional sentence timings for highlighting. */
export interface CaptionCue {
  kind: CueKind.CAPTION
  /** The whole utterance, as one string. */
  text: string
  /** Which utterance this belongs to; several cues may share one id. */
  utteranceId: string
  /** The sentence split, in order, for sentence-sync highlighting. */
  segments?: CaptionSegment[]
  /** BCP-47 tag when the host knows it, so a renderer can pick its own line-breaking policy. */
  language?: string
  /** How far into the utterance playback already is; absent = nothing has played. */
  elapsedMs?: number
}

/** One sentence of a caption, so a renderer can highlight what is being spoken. */
export interface CaptionSegment {
  /** The words themselves. */
  text: string
  /** Start offset from the utterance's beginning, in milliseconds; absent = follows the previous. */
  atMs?: number
  /** How long this sentence is spoken for, when the host knows. */
  durationMs?: number
}

/** What a `ResetCue` hands back to the renderer's saved state. */
export enum ResetScope {
  /** Clear the expression. */
  EXPRESSION = 'expression',
  /** Stop the motion. */
  MOTION = 'motion',
  /** Take down an `EffectCue` family's effect. */
  EFFECT = 'effect',
  /** Take the profile off. */
  PROFILE = 'profile',
  /** Release a `GazeCue` override back to the live pointer. */
  GAZE = 'gaze',
  /** Give the camera back to the renderer's default framing. */
  VIEW = 'view',
  /** Put the model back where the renderer keeps it: position, scale and rotation. */
  TRANSFORM = 'transform',
  /** Take down text a `CaptionCue` put up. */
  CAPTION = 'caption',
  /** Reset everything. */
  ALL = 'all',
}

/** Hand the named state back to the renderer's saved state. */
export interface ResetCue {
  kind: CueKind.RESET
  scope: ResetScope
}

/** Encode this mount's current canvas; a failed encode fails the whole transaction. */
export interface CaptureCue {
  kind: CueKind.CAPTURE
}

/** One cue of any kind. */
export type Cue
  = | LoadCue
    | ActCue
    | ExpressionCue
    | MotionCue
    | EffectCue
    | ProfileCue
    | GazeCue
    | ViewCue
    | CaptionCue
    | ResetCue
    | CaptureCue
