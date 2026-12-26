/**
 * The one way this driver manipulates a renderer.
 *
 * Three callers, two interfaces, one object:
 *
 *   - **cue control** — `mount/Live2DMount.vue` receives a `CueEnvelope` from the host and hands it to
 *     `applyCueEnvelope`, which is a thin translation onto `Live2DRenderer` and nothing else;
 *   - **direct control** — driver code that owns an element in this window (the settings preview) calls
 *     `createLive2DRenderer` and then `Live2DRenderer`'s members. No mount, no mount id, no envelope, and nothing in the
 *     registry or a manager ever learns that it exists;
 *   - **authoring** — `Live2DAuthoring`, the facet an inspection tool edits: what is drawn (drawables and the parts that
 *     group them), what it is painted with (atlases), and what it can be (parameters). A separate interface on purpose.
 *     A cue layer must never be able to swap a texture, and an editor must never be able to play a motion behind the
 *     character's back; one interface holding both would make each of them capable of the other's job.
 *
 * Neither interface is the contract's `CueSink`. A cue is a host's intent packaged for an address; these are the
 * driver's own verbs. Keeping them apart is what makes the direct caller possible at all — it has no envelope to send
 * and nobody to answer, and a `CueSink` would force it to invent both.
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

import type { ExpressionHoldOptions } from '../live2d/expression'
import type { Live2DAtlas, Live2DDrawable, Live2DParameter, Live2DPart } from '../live2d/view'

/** One frame, in the shape the contract's `CAPTURE` cue carries. */
export interface Live2DCapture {
  mime: string
  data: ArrayBuffer
  width: number
  height: number
}

/**
 * Why a load did not produce a model.
 *
 * Three of the four are the host's §5.6 rows (asset, profile) or a transport-class failure; the code rather than the
 * message, because the cue layer maps it to a `ContractFailureCode` and a UI maps it to a verdict. `internal` keeps
 * the engine's own message so a parse failure is diagnosable.
 */
export type Live2DLoadRefusal
  = | { code: 'asset-missing', message: string }
    | { code: 'profile-missing', message: string }
    | { code: 'internal', message: string }

export type Live2DLoadOutcome = { ok: true } | { ok: false, refusal: Live2DLoadRefusal }

/** What a renderer is showing, and how far it got. */
export interface Live2DRendererState {
  readiness: RendererMountReadinessState
  /** The model on screen. Set only after a successful load; a refused load leaves it out. */
  modelId?: ModelId
  /** The saved profile this renderer adopted, when it applied one. A try-on does not adopt. */
  profileId?: ModelProfileId
}

/** Whether a profile could be applied. `missing` still draws the default look, and adopts nothing. */
export type Live2DProfileOutcome = 'applied' | 'missing'

export interface Live2DRenderer {
  /** What is on screen right now. Cheap and synchronous; it is read on every cue. */
  state: () => Live2DRendererState
  /**
   * Load one model, and adopt the profile named with it.
   *
   * Idempotence is the caller's: a cue layer sends this once per model (the mount tracks what it has loaded), and a
   * direct caller calls it when its own model changes. A second call with the same model re-parses it.
   */
  load: (model: { modelId: ModelId, profileId?: ModelProfileId }) => Promise<Live2DLoadOutcome>
  /**
   * Show one expression, resolving it against this model's own catalogue.
   *
   * `false` when the model declares no expression the key can name — a refusal, not a failure. `options` carries how much
   * of it to show and how long to hold it; absent, the expression holds until the next one replaces it, and the cue layer
   * supplies the transient default (`renderer/cues.ts`).
   */
  applyExpression: (key: string, options?: ExpressionHoldOptions) => Promise<boolean>
  /** Apply an observed speech frame's mouth shape; never a cue. `undefined` leaves an analyzer without a mouth value alone. */
  applySpeechMouth: (mouthOpen: number | undefined, viseme?: string) => void
  /** Rejects when the key is not a motion this driver can play; resolves `true` when the motion finished. */
  playMotion: (key: string, repeat?: number) => Promise<boolean>
  /**
   * Apply one stored profile body.
   *
   * `adopt` is the difference between "this is now what I show" and a try-on: an adopted profile is what a later
   * `reset(PROFILE)` restores, a try-on leaves the saved one in place.
   */
  applyProfile: (profileId: ModelProfileId, options?: { adopt?: boolean }) => Promise<Live2DProfileOutcome>
  setGaze: (mode: GazeMode, point?: RendererMountPoint) => boolean
  setCaption: (text: string) => void
  /**
   * Apply one reset scope. `PROFILE` re-applies the adopted body and resolves `true` when this renderer has one; every
   * other scope resets the view, and `ALL` also puts the adopted body back.
   */
  reset: (scope: ResetScope) => Promise<boolean>
  capture: () => Promise<Live2DCapture | null>
  occupiesPoint: (point: RendererMountPoint) => boolean
  hitTest: (point: RendererMountPoint) => RendererMountHitArea | null
  stopAll: () => void
  setVisible: (visible: boolean) => void
  setPaused: (paused: boolean) => void
  /**
   * Feed one event from the host's pointer stream.
   *
   * One cursor, one measurement: once a `PLATFORM` event has been seen, this renderer follows that source and ignores
   * the element's own mouse positions and its `leave` (P3-D31). Touch and pen always pass.
   */
  applyPointer: (event: RendererPointerEvent) => void
  /** A point in this renderer's own box, for a caller that has its own element and no host pointer service. */
  setPointerAt: (point?: RendererMountPoint) => void
  dispose: () => void
  /** Every readiness or model change, for a consumer that reports them (a mount forwards them to the host). */
  onChange: (handler: (state: Live2DRendererState) => void) => Unsubscribe
}

/**
 * What an inspection tool may do to a renderer it is looking at.
 *
 * The L-HACK panel is the only caller, and it is driver UI: it finds this object through `authoring/live` (the driver's
 * own index of what it is drawing), never through the host. Everything here reads or writes the **live model**; the
 * archive half of an edit — staging a texture and exporting a patched zip — is `authoring/`, because it is about bytes
 * rather than about drawing.
 *
 * Three questions, and the switches that answer them:
 *
 *   - **what is drawn** — `drawables()` (each naming its atlas, its region on it, its part, its order and its blend),
 *     `parts()` (the groups those drawables belong to), and the two visibility switches;
 *   - **what it is painted with** — `atlases()` and `replaceAtlas()`;
 *   - **what it can be** — `parameters()`, the model's own vocabulary with the range it declares.
 *
 * The vocabulary stops there on purpose. A member that played a motion or applied an expression would make this a
 * second cue sink, and a member that read a texture's PIXI object would make the caller a second renderer; everything
 * above is a plain value or a write to a number the core already owns.
 */
export interface Live2DAuthoring {
  /** The loaded model's atlases, in texture order. Empty when nothing is loaded. */
  atlases: () => Live2DAtlas[]
  /** Swap one atlas in the live model. `false` for an index the model does not have, or an image that will not decode. */
  replaceAtlas: (index: number, url: string) => Promise<boolean>
  /** The loaded model's drawables, in the core's order. Empty when nothing is loaded. */
  drawables: () => Live2DDrawable[]
  /** Hide or show one drawable. `false` for an id this model does not declare. */
  setDrawableHidden: (id: string, hidden: boolean) => boolean
  /** The loaded model's parts, in the core's order, with what each one owns. Empty when nothing is loaded. */
  parts: () => Live2DPart[]
  /** Hide or show a part — every drawable it owns, descendants included. `false` for a part this model does not declare. */
  setPartHidden: (id: string, hidden: boolean) => boolean
  /** Every parameter the model declares, with its own range. Empty when nothing is loaded. */
  parameters: () => Live2DParameter[]
}
