/**
 * The one way this driver manipulates a renderer.
 *
 * Two callers, one interface (P3-D36):
 *
 *   - **cue control** — `mount/VRMMount.vue` receives a `CueEnvelope` and hands it to `applyCueEnvelope`, a thin
 *     translation onto `VRMRenderer` and nothing else;
 *   - **direct control** — driver code that owns an element (a preview, the dev route) calls `createVRMRenderer`
 *     and then the members here. No mount, no envelope, nothing in the registry learns it exists.
 *
 * There is deliberately **no authoring facet yet**: the VRM inspection surface (mesh surgery, MToon editing) is
 * deferred with the spike's V-HACK port, and a dead interface is worse than a missing one.
 *
 * Neither interface is the contract's `CueSink`. A cue is a host's intent packaged for an address; these are the
 * driver's own verbs — which is what keeps the direct caller possible at all.
 */
import type {
  GazeMode,
  ModelId,
  ModelProfileId,
  RendererMountHitArea,
  RendererMountPoint,
  RendererMountReadinessState,
  RendererPointerEvent,
  ResetScope,
  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

/** One frame, in the shape the contract's `CAPTURE` cue carries. */
export interface VRMCapture {
  mime: string
  data: ArrayBuffer
  width: number
  height: number
}

/**
 * Why a load did not produce a model.
 *
 * `asset-missing` and `profile-missing` are the host's §5.6 verdicts; `internal` keeps the engine's own message
 * so a parse failure is diagnosable. The code, not the message, because the cue layer maps it to a
 * `ContractFailureCode` — a failed load is the whole send's error, never a per-slot rejection.
 */
export type VRMLoadRefusal
  = | { code: 'asset-missing', message: string }
    | { code: 'profile-missing', message: string }
    | { code: 'internal', message: string }

export type VRMLoadOutcome = { ok: true } | { ok: false, refusal: VRMLoadRefusal }

/** What a renderer is showing, and how far it got. */
export interface VRMRendererState {
  readiness: RendererMountReadinessState
  /** The model on screen. Set only after a successful load; a refused load leaves it out. */
  modelId?: ModelId
  /** The saved profile this renderer adopted, when it applied one. A try-on does not adopt. */
  profileId?: ModelProfileId
}

/** Whether a profile could be applied. `missing` still draws the default look, and adopts nothing. */
export type VRMProfileOutcome = 'applied' | 'missing'

export interface VRMRenderer {
  /** What is on screen right now. Cheap and synchronous; it is read on every cue. */
  state: () => VRMRendererState
  /**
   * Load one model, and adopt the profile named with it.
   *
   * Idempotence is the caller's: the mount tracks what it has loaded; a second call re-parses. The custom VRMA
   * catalogue is compiled against the new rig inside, because motion keys name VRMAs as readily as clips.
   */
  load: (model: { modelId: ModelId, profileId?: ModelProfileId }) => Promise<VRMLoadOutcome>
  /**
   * Show one expression, resolving it against the loaded rig's expression manager.
   *
   * `false` when the model has no expression the key can name — a refusal, not a failure. `holdMs` schedules the
   * return to the profile's rest face; absent, the cue layer supplies the transient default (P3-D39).
   */
  applyExpression: (key: string, options?: { intensity?: number, holdMs?: number }) => Promise<boolean>
  /** Apply an observed speech frame's mouth shape; never a cue. `undefined` leaves an analyzer without a mouth value alone. */
  applySpeechMouth: (mouthOpen: number | undefined, viseme?: string) => void
  /** Resolves `true` when the animation finished, `false` when the key is unknown or a newer motion replaced it. */
  playMotion: (key: string, repeat?: number) => Promise<boolean>
  /**
   * Apply one stored profile body.
   *
   * `adopt` is the difference between "this is now what I show" and a try-on: an adopted profile is what a later
   * `reset(PROFILE)` restores; a try-on leaves the saved one in place (P3-D14).
   */
  applyProfile: (profileId: ModelProfileId, options?: { adopt?: boolean }) => Promise<VRMProfileOutcome>
  /** `TARGET`/`POINT_OF_INTEREST` are refused (false) until the framing vocabulary ships. */
  setGaze: (mode: GazeMode, point?: RendererMountPoint) => boolean
  setCaption: (text: string) => void
  /**
   * Apply one reset scope. `PROFILE` re-applies the adopted body and answers `true` when this renderer has one;
   * every other scope resets the view, and `ALL` also puts the adopted body back.
   */
  reset: (scope: ResetScope) => Promise<boolean>
  capture: () => Promise<VRMCapture | null>
  occupiesPoint: (point: RendererMountPoint) => boolean
  /** Always `null`: the VRM driver declares `hitAreas: false`; mesh-level hit testing is deferred. */
  hitTest: (point: RendererMountPoint) => RendererMountHitArea | null
  stopAll: () => void
  setVisible: (visible: boolean) => void
  setPaused: (paused: boolean) => void
  /**
   * Feed one event from the host's pointer stream.
   *
   * One cursor, one measurement: once a `PLATFORM` event has been seen, this renderer follows that source and
   * ignores the element's own positions and its `leave` (P3-D31). Touch and pen always pass.
   */
  applyPointer: (event: RendererPointerEvent) => void
  /** A point in this renderer's own box, for a caller with its own element and no host pointer service. */
  setPointerAt: (point?: RendererMountPoint) => void
  dispose: () => void
  /** Every readiness or model change, for a consumer that reports them (a mount forwards them to the host). */
  onChange: (handler: (state: VRMRendererState) => void) => Unsubscribe
}
