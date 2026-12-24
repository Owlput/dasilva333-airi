/**
 * One mounted model viewport: the props the host passes, the emits it listens to, and the methods
 * it may call.
 */
import type { Component } from 'vue'

import type { CueKind, CueRejection, CueSink } from './cues'
import type { CharacterId } from './model'
import type {
  ContractFailure,
  ModelDriverId,
  OperationNonce,
  RendererMountPoint,
  RendererMountPurpose,
  RendererMountReadinessState,
  RendererMountSurfaceKind,
} from './shared'

/** How the user can interact with this mount. */
export enum RendererMountInteractionMode {
  /** Direct touch input. */
  TACTILE = 'tactile',
  /** Orbit the camera. */
  ORBIT = 'orbit',
  /** Drag the model. */
  DRAG = 'drag',
  /** Position the model. */
  POSITIONING = 'positioning',
  /** No interaction. */
  NONE = 'none',
}

/** A renderer-native interaction region changing under the pointer; edge-triggered per change. */
export interface RendererMountHitAreaChange {
  areaId: string
  /** `true` = the pointer entered this region; `false` = it left it. */
  entered: boolean
}

/** The host's read on whether the current render load is sustainable. */
export enum RendererQualityHint {
  /** The host can keep up. */
  FULL = 'full',
  /** The host is struggling; lower the quality. */
  REDUCED = 'reduced',
}

/**
 * Props every mount must accept; the container's box is the viewport, and the host never touches the
 * renderer's drawing.
 */
export interface RendererMountProps {
  /** Which driver owns this mount; useful for shared host overlays. */
  modelDriverId?: ModelDriverId
  /** This mount's identity, minted by the host; opaque, unique and never reused. */
  mountId: string
  /** The character this mount serves, when it serves one. */
  characterId?: CharacterId
  /** What this mount is for, as the interface that created it decided. */
  purpose: RendererMountPurpose
  /** Host-decided pause. Renderers MUST honour it and never self-pause. */
  paused: boolean
  /** Host-decided visibility; skip work while false. */
  visible: boolean
  /** Accessibility preference rather than a transient load decision. Absent = `false`. */
  reducedMotion?: boolean
  /** Signals whether the host can keep up; on `REDUCED` the renderer SHOULD lower quality. */
  qualityHint?: RendererQualityHint
  /**
   * Which pointer interaction this mount accepts; the host delivers pointer events, so a renderer must
   * not bind its own.
   */
  interactionMode?: RendererMountInteractionMode
  /** Which host surface the viewport sits on; a label, not this mount's identity. */
  surface: RendererMountSurfaceKind
}

/** Lifecycle emits every mount reports, whatever it renders. */
export interface RendererMountLifecycleEmits {
  /** Readiness state transitions, does not hold real values. */
  'state-change': (state: RendererMountReadinessState) => void
  /** First real frame presented; the host uses it to hide loading UI. */
  'first-frame': () => void
  /** Whether the render context is still valid. */
  'context-change': (isContextValid: boolean) => void
  /** The mount has been disposed. */
  'disposed': () => void
  /** A mount failure. */
  'error': (failure: ContractFailure) => void
}

/** Emits beyond the lifecycle, for interaction and cue results. */
export interface RendererMountEmits extends RendererMountLifecycleEmits {
  /** An interaction region changed under the pointer; fires on edges only. */
  'hit-area-change': (change: RendererMountHitAreaChange) => void
  /** A motion this host asked for finished; echoes the transaction's `nonce`. */
  'animation-finished': (nonce: OperationNonce) => void
  /** A cue could not be handled; carries the transaction `nonce`. */
  'cue-rejected': (payload: { nonce: OperationNonce, index: number, kind: CueKind, reason: CueRejection }) => void
}

/** One interaction region of a mounted model, as the renderer names it. */
export interface RendererMountHitArea {
  /** The renderer's own identifier for this region; stable across calls. */
  areaId: string
  /** The region's name as the model's own data declares it (`Head`, `Body`, …). */
  name: string
}

/** How thoroughly a mount is torn down; the host chooses. */
export enum RendererMountDisposeStrategy {
  /** Keeps parsed/GPU resources alive for a fast re-mount of the same model. */
  SHALLOW = 'shallow',
  /** Releases everything. */
  DEEP = 'deep',
}

/** Methods the host may call on a mounted renderer; presence is declared in `ModelDriverCapabilities`. */
export interface RendererMountExposed {
  /** Requires `ModelDriverCapabilities.occupiesPoint`; whether anything is drawn at `point`. */
  occupiesPoint?: (point: RendererMountPoint) => boolean
  /** Requires `ModelDriverCapabilities.hitTest`; the interaction region covering `point`, or `null`. */
  hitTest?: (point: RendererMountPoint) => RendererMountHitArea | null
  /** Requires `ModelDriverCapabilities.stopAll`; used on pause and teardown. */
  stopAll?: () => void
  /** Release this mount's resources; requires `ModelDriverCapabilities.dispose`. */
  dispose?: (strategy: RendererMountDisposeStrategy) => void
  /** Apply the transactions addressed to this mount; this is how a `LoadCue` arrives. */
  cues: CueSink
}

/** The complete component contract a renderer publishes. */
export interface RendererMountComponentContract {
  props: RendererMountProps
  emits: RendererMountEmits
  exposed: RendererMountExposed
}

/**
 * A bundled Vue component, or the tag name of a custom element that owns its renderer.
 *
 * Runtime-loaded drivers use the tag form: they mount their own Vue app in the element, receive
 * host props as DOM properties, and emit DOM `CustomEvent`s. The host's Vue instance is never
 * passed into, or shared with, that element.
 */
export type RendererMountComponent = Component<
  RendererMountComponentContract['props'],
  RendererMountComponentContract['exposed']
> | string

/** A resolved mount entry module; `default` is the component the host mounts. */
export interface RendererMountComponentModule {
  default: RendererMountComponent
}
