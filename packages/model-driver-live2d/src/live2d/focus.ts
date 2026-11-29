/**
 * Where the head and eyes point: the pointer, when the user is moving one, and a slow random drift when not.
 *
 * Three small pieces, all in the mount's own space, which is what makes this portable: the host hands the mount a
 * pointer in box-relative CSS pixels (`RendererPointerService`) and the mount knows where it drew the model, so nothing
 * here needs a window, a screen or a renderer singleton.
 *
 * The mapping is a **rectangle**, not the library's `Live2DModel.focus()`: the box edge is `±1` on each axis, measured
 * from the model's own centre. `focus()` normalizes by `atan2` onto the unit circle, which saturates near the corners
 * and reads as a head that stops turning before the pointer reaches the frame.
 */

/** A direction, normalized to `[-1, 1]` on both axes. `y` is positive **up**, matching Cubism's own convention. */
export interface FocusTarget {
  x: number
  y: number
}

export const NEUTRAL_FOCUS: FocusTarget = Object.freeze({ x: 0, y: 0 })

const clampUnit = (value: number) => Math.min(1, Math.max(-1, value))

/**
 * Convert a pointer inside the mount's box into a focus target.
 *
 * `point` is box-relative CSS pixels, `size` is the box, `anchor` is the model's centre in the same space (the fit's
 * `x`/`y`, not the box centre: an off-centre profile should not skew which way "right" is).
 *
 * The result is clamped, so a gesture captured outside the box (which the contract allows) points at the edge instead
 * of driving the head past its own limit.
 */
export function normalizePointerTarget(
  point: { x: number, y: number },
  size: { width: number, height: number },
  anchor: { x: number, y: number },
): FocusTarget {
  const halfWidth = Math.max(1, size.width) / 2
  const halfHeight = Math.max(1, size.height) / 2
  return {
    // `+ 0` folds `-0` into `0`: a pointer exactly on the model's centre otherwise answers a negative zero, which is
    // equal by value but not by `Object.is`, so it would make two identical gazes compare unequal.
    x: clampUnit((point.x - anchor.x) / halfWidth) + 0,
    // Screen y grows downward and the face's y grows upward, so the sign flips here, once.
    y: clampUnit(-(point.y - anchor.y) / halfHeight) + 0,
  }
}

/**
 * Where the gaze turns about: the fit's centre, moved to the eyes (P3-D31).
 *
 * The library's focus controller rotates the model about its own centre, which for a bust that fills the box is the
 * chest. `eyeOffset` is a percentage of the model's **rendered** size, so this is the one place the two vocabularies
 * meet: the anchor is in the mount's CSS pixels, the offset is in percent of the drawing.
 */
export function gazeAnchor(
  anchor: { x: number, y: number },
  rendered: { width: number, height: number },
  eyeOffset: { x: number, y: number },
): { x: number, y: number } {
  return {
    x: anchor.x + (eyeOffset.x / 100) * rendered.width,
    y: anchor.y + (eyeOffset.y / 100) * rendered.height,
  }
}

/**
 * One step of the first-order follow the pointer uses.
 *
 * `followSpeed` is the legacy panel's number: a fraction of the remaining distance covered per rendered frame, so the
 * motion is frame-rate dependent by construction. That is deliberate — matching PIXI's own `ticker.maxFPS` throttling,
 * which lengthens the frame rather than the time constant, both stay consistent.
 */
export function stepFocus(current: FocusTarget, target: FocusTarget, followSpeed: number): FocusTarget {
  const speed = Math.min(1, Math.max(0.01, followSpeed))
  return {
    x: current.x + (target.x - current.x) * speed,
    y: current.y + (target.y - current.y) * speed,
  }
}

/** A random drift target for an untracked gaze, and when the next one is due. */
export interface SaccadeState {
  target: FocusTarget
  /** Seconds, on the same clock the view ticks with. */
  nextAt: number
  /** The last time a target was chosen, so a clock that jumps backwards is noticed rather than obeyed. */
  lastAt: number
}

const SACCADE_INTERVAL_STEP_MS = 400

/**
 * Cumulative probabilities and buckets for the interval between saccades, in 400 ms steps from 800 ms.
 *
 * Copied from the legacy renderer's table (`utils/eye-motions.ts`): a drift that is *not* uniform is what makes an idle
 * face read as alive — most saccades land within a second, and the occasional long one is what stops it looking like a
 * metronome.
 */
const SACCADE_INTERVALS: Array<[cumulative: number, ms: number]> = [
  [0.075, 800],
  [0.185, 1_200],
  [0.310, 1_600],
  [0.450, 2_000],
  [0.575, 2_400],
  [0.625, 2_800],
  [0.665, 3_200],
  [0.695, 3_600],
  [0.715, 4_000],
  [1.000, 4_400],
]

/** One interval, in milliseconds. */
export function randomSaccadeInterval(random: () => number = Math.random): number {
  const roll = random()
  for (const [cumulative, ms] of SACCADE_INTERVALS) {
    if (roll <= cumulative)
      return ms + random() * SACCADE_INTERVAL_STEP_MS
  }
  return SACCADE_INTERVALS[SACCADE_INTERVALS.length - 1][1] + random() * SACCADE_INTERVAL_STEP_MS
}

/**
 * A drift state whose first target is due immediately.
 *
 * `nextAt: -1` is the legacy initial value and means "pick one on the first frame": a freshly mounted model looks
 * somewhere at once instead of staring dead ahead for three seconds.
 */
export function createSaccade(): SaccadeState {
  return { target: NEUTRAL_FOCUS, nextAt: -1, lastAt: -1 }
}

/**
 * Advance the drift, answering the target to look at.
 *
 * `y` is biased upward (`-1`..`0.7`): a resting gaze sits slightly above the horizon, and a symmetric range reads as
 * the model staring at its own feet half the time.
 */
export function stepSaccade(
  state: SaccadeState,
  nowSeconds: number,
  random: () => number = Math.random,
): FocusTarget {
  if (nowSeconds >= state.nextAt || nowSeconds < state.lastAt) {
    state.target = { x: random() * 2 - 1, y: random() * 1.7 - 1 }
    state.lastAt = nowSeconds
    state.nextAt = nowSeconds + randomSaccadeInterval(random) / 1_000
  }
  return state.target
}
