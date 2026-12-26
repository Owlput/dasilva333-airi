/**
 * The one way this driver manipulates a renderer.
 *
 * Two callers, one interface (P3-D36):
 *
 *   - **cue control** — `mount/MMDMount.vue` receives a `CueEnvelope` and hands it to `applyCueEnvelope`, a thin
 *     translation onto `MMDRenderer` and nothing else;
 *   - **direct control** — driver code that owns an element (a preview, the dev route) calls `createMMDRenderer`
 *     and then the members here. No mount, no envelope, nothing in the registry learns it exists.
 *
 * The MMD shape differs from the VRM one in exactly two places, both consequences of the format: there is **no
 * caption facet** (the manifest declares no `CAPTION` cue — a PMX has no text surface the way a Live2D card
 * does), and there is a **motion catalogue** (VMDs are separate files, so importing, listing and deleting
 * motions is driver-visible, not a side effect of loading the model).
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
export interface MMDCapture {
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
export type MMDLoadRefusal
  = | { code: 'asset-missing', message: string }
    | { code: 'profile-missing', message: string }
    | { code: 'internal', message: string }

export type MMDLoadOutcome = { ok: true } | { ok: false, refusal: MMDLoadRefusal }

/** What a renderer is showing, and how far it got. */
export interface MMDRendererState {
  readiness: RendererMountReadinessState
  /** The model on screen. Set only after a successful load; a refused load leaves it out. */
  modelId?: ModelId
  /** The saved profile this renderer adopted, when it applied one. A try-on does not adopt. */
  profileId?: ModelProfileId
}

/** Whether a profile could be applied. `missing` still draws the default look, and adopts nothing. */
export type MMDProfileOutcome = 'applied' | 'missing'

/** One registered motion, as the mount reports it to the provider for the vocabulary and the panel. */
export interface MMDCatalogue {
  morphs: Array<{ name: string, slot?: string }>
  resolvedSlots: string[]
  /** Raw PMX bone names, kept so gaze-bone discovery survives without a live rig. */
  gazeBones: string[]
  motions: Array<{ name: string, durationMs?: number }>
}

export interface MMDRenderer {
  /** What is on screen right now. Cheap and synchronous; it is read on every cue. */
  state: () => MMDRendererState
  /**
   * Load one model, and adopt the profile named with it.
   *
   * Idempotence is the caller's: the mount tracks what it has loaded; a second call re-parses. Stored custom
   * VMDs are registered against the new rig inside, because motion keys name VMDs as readily as names.
   */
  load: (model: { modelId: ModelId, profileId?: ModelProfileId }) => Promise<MMDLoadOutcome>
  /**
   * Show one expression: emotion name, resolved slot, or raw morph (the precedence lives in mmd/expressions).
   *
   * `false` when the model cannot draw the key — a refusal, not a failure. `holdMs` schedules the return to
   * the profile's rest face; absent, the cue layer supplies the transient default (P3-D39).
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
  applyProfile: (profileId: ModelProfileId, options?: { adopt?: boolean }) => Promise<MMDProfileOutcome>
  /** `POINT_OF_INTEREST` is refused (false); the framing vocabulary this would need has no MMD renderer yet. */
  setGaze: (mode: GazeMode, point?: RendererMountPoint) => boolean
  /**
   * Apply one reset scope. `PROFILE` re-applies the adopted body and answers `true` when this renderer has one;
   * every other scope resets the view.
   */
  reset: (scope: ResetScope) => Promise<boolean>
  capture: () => Promise<MMDCapture | null>
  occupiesPoint: (point: RendererMountPoint) => boolean
  /** Always `null`: the MMD driver declares `hitAreas: false`; morph-level hit testing is deferred. */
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
  /** Register a stored VMD (bytes from the motion store) against the live rig; rejects with a readable reason. */
  addMotion: (name: string, bytes: Uint8Array) => Promise<{ durationMs: number }>
  removeMotion: (name: string) => void
  /** The live rig's discovered catalogue — what a mount writes back into the stored record. */
  catalogue: () => MMDCatalogue
  /** Material names + opacities, for the appearance panel. */
  materials: () => Array<{ name: string, opacity: number }>
  dispose: () => void
  /** Every readiness or model change, for a consumer that reports them (a mount forwards them to the host). */
  onChange: (handler: (state: MMDRendererState) => void) => Unsubscribe
}
