/**
 * The one way this driver manipulates a renderer.
 *
 * Two callers, one interface (P3-D36): the mount translates cue envelopes onto it, and driver code that owns
 * an element (preview, dev route) calls it directly. The Spine shape differs from the MMD one in three
 * places, all consequences of the format:
 *
 *   - no motion-file vocabulary (animations live inside the skeleton: nothing to add/remove — the catalogue
 *     is* the motion library);
 *   - no gaze/pointer members at all (the manifest declares no GAZE cue and no interaction mode; the legacy
 *     head-pose was a speech-bubble anchor, not a cue surface);
 *   - two wardrobe axes with real file-level backing: **variant** (another skeleton inside the same ZIP —
 *     switching reloads) and **skin** (named attachment set — switching is one `setSkin` + setup-pose
 *     restore, no reload).
 */
import type {
  ModelId,
  ModelProfileId,
  RendererMountHitArea,
  RendererMountPoint,
  RendererMountReadinessState,
  ResetScope,
  Unsubscribe,
} from '@proj-airi/stage-renderer-sdk'

import type { SpineModel0 } from '../spine/model0'

/** One frame, in the shape the contract's `CAPTURE` cue carries. */
export interface SpineCapture {
  mime: string
  data: ArrayBuffer
  width: number
  height: number
}

/**
 * Why a load did not produce a model.
 *
 * `asset-missing` and `profile-missing` are the host's §5.6 verdicts; `internal` keeps the engine's own
 * message. A failed load is the whole send's error, never a per-slot rejection.
 */
export type SpineLoadRefusal
  = | { code: 'asset-missing', message: string }
    | { code: 'profile-missing', message: string }
    | { code: 'internal', message: string }

export type SpineLoadOutcome = { ok: true } | { ok: false, refusal: SpineLoadRefusal }

/** What a renderer is showing, and how far it got. */
export interface SpineRendererState {
  readiness: RendererMountReadinessState
  /** The model on screen. Set only after a successful load; a refused load leaves it out. */
  modelId?: ModelId
  /** The saved profile this renderer adopted, when it applied one. A try-on does not adopt. */
  profileId?: ModelProfileId
}

/** Whether a profile could be applied. `missing` still draws the default look, and adopts nothing. */
export type SpineProfileOutcome = 'applied' | 'missing'

/** What the live runtime knows — written back onto the stored record after every successful load. */
export interface SpineCatalogue {
  animations: Array<{ name: string, durationMs?: number }>
  skins: string[]
  variants: string[]
  /** Emotion keys that actually resolved to animations on this skeleton (the prompt's expression set). */
  resolvedEmotions: string[]
  /** The version the skeleton actually parsed with — detection is re-verified at load. */
  spineVersion?: string
  /** The sidecar facts retained (never acted on): hit-area and motion keys of the deferred tactile engine. */
  model0?: SpineModel0
}

export interface SpineRenderer {
  /** What is on screen right now. Cheap and synchronous; it is read on every cue. */
  state: () => SpineRendererState
  /**
   * Load one model, and adopt the profile named with it.
   *
   * Idempotence is the caller's: the mount tracks what it has loaded; a second call re-parses. The variant
   * named by the profile (or the primary) is what comes up.
   */
  load: (model: { modelId: ModelId, profileId?: ModelProfileId }) => Promise<SpineLoadOutcome>
  /**
   * Show one expression: an AIRI emotion key (mapped through `EMOTION_ANIMATIONS`) or a raw animation name,
   * fuzzy-resolved. `false` when nothing on this skeleton answers the key — a refusal, not a failure.
   *
   * `holdMs` loops the animation on the emotion track until the hold expires, then reverts to idle; absent,
   * the cue layer supplies the transient default (P3-D39) and the one-shot auto-clears on complete (legacy).
   */
  applyExpression: (key: string, options?: { intensity?: number, holdMs?: number }) => Promise<boolean>
  /** Apply an observed speech frame's mouth shape; never a cue. `undefined` leaves an analyzer without a mouth value alone. */
  applySpeechMouth: (mouthOpen: number | undefined, viseme?: string) => void
  /** Resolves `true` when the animation finished, `false` when the key is unknown or a newer motion replaced it. */
  playMotion: (key: string, repeat?: number) => Promise<boolean>
  /**
   * Apply one stored profile body.
   *
   * `adopt` is the difference between "this is now what I show" and a try-on: an adopted profile is what a
   * later `reset(PROFILE)` restores (P3-D14). A variant change reloads the runtime inside.
   */
  applyProfile: (profileId: ModelProfileId, options?: { adopt?: boolean }) => Promise<SpineProfileOutcome>
  /**
   * Apply one reset scope. `PROFILE` re-applies the adopted body and answers `true` when this renderer has
   * one; every other scope resets the view.
   */
  reset: (scope: ResetScope) => Promise<boolean>
  capture: () => Promise<SpineCapture | null>
  occupiesPoint: (point: RendererMountPoint) => boolean
  /** Always `null`: the Spine driver declares `hitAreas: false`; the tactile engine is deferred with it. */
  hitTest: (point: RendererMountPoint) => RendererMountHitArea | null
  stopAll: () => void
  setVisible: (visible: boolean) => void
  setPaused: (paused: boolean) => void
  /** Swap the skin (attachment set) on the live skeleton. `false` when the name does not exist. */
  setSkin: (name: string) => Promise<boolean>
  /** Reload the runtime on another variant of the same ZIP. `false` when the variant name does not exist. */
  setVariant: (name: string) => Promise<boolean>
  /** The live runtime's discovered catalogue — what a mount writes back into the stored record. */
  catalogue: () => SpineCatalogue
  dispose: () => void
  /** Every readiness or model change, for a consumer that reports them (a mount forwards them to the host). */
  onChange: (handler: (state: SpineRendererState) => void) => Unsubscribe
}
