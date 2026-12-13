/**
 * Pure motion-playback rules: crossfade timing, the idle placeholder, and mixer-event bookkeeping.
 *
 * The VMD clip itself comes from `MMDLoader.loadAnimation` (a DOM/Three concern); what lives here is the
 * decision logic the animation manager exposes — which is a direct port of
 * `packages/stage-ui-mmd/src/composables/mmd/animation-manager.ts`, minus the Vue-less class wrapper, so the
 * loop semantics (placeholder never loops, one-shots revert to idle, repeat never echoes) are testable over a
 * fake mixer.
 */
import type { AnimationClip } from 'three'

/** Legacy DEFAULT_CROSSFADE seconds (animation-manager.ts:8). */
export const CROSSFADE_SECONDS = 0.4

/** Duration of the track-less placeholder clip — huge so the mixer's `loop` event never fires (animation-manager.ts:87-91). */
export const PLACEHOLDER_CLIP_NAME = '__mmd_empty__'
export const PLACEHOLDER_CLIP_DURATION = Number.MAX_SAFE_INTEGER

/** Clip duration in whole milliseconds, rounded for the motion panel and duration cache. */
export function clipDurationMs(clip: Pick<AnimationClip, 'duration'>): number {
  return Math.max(1, Math.round(clip.duration * 1000))
}

/**
 * A VMD-derived clip is playable only if it carries model tracks: the loader hands camera/light-only VMDs
 * back as an object without `.tracks`, and a 0-track clip against a non-matching rig binds nothing — the
 * legacy stack only console-warned; the driver answers with a real failure the panel can show
 * (`composables/mmd/loader.ts:64-84`, MMD.vue:617-622).
 */
export function clipPlayability(clip: unknown): { playable: true } | { playable: false, reason: string } {
  if (!clip || typeof clip !== 'object')
    return { playable: false, reason: 'The VMD produced no animation data' }
  const tracks = (clip as { tracks?: unknown[] }).tracks
  if (!Array.isArray(tracks))
    return { playable: false, reason: 'The VMD carries no model motion (camera/light only)' }
  if (tracks.length === 0)
    return { playable: false, reason: 'The VMD produced 0 animation tracks — its bone names do not match this model' }
  return { playable: true }
}

/**
 * Play-decision table, one entry per outcome the animation manager can reach — extracted from the legacy
 * playAction branches so the cue layer's expectations (loop motions never echo finished, unknown names are
 * refused synchronously) are testable.
 */
export interface MotionPlayDecision {
  /** Whether the name was registered at all. */
  registered: boolean
  /** Whether completion should ever be reported (loops are not one-shots). */
  reportsFinish: boolean
}

export function motionPlayDecision(registered: boolean, repeat: boolean): MotionPlayDecision {
  return { registered, reportsFinish: registered && !repeat }
}
