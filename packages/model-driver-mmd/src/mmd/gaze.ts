/**
 * Pure gaze math: which bones to drive, where they should look, and how fast they get there.
 *
 * The legacy controller (`packages/stage-ui-mmd/src/composables/mmd/gaze.ts`) rotates the eye bones directly
 * after `MMDAnimationHelper.update()` — the 両目 control bone would be too late because the grant solver has
 * already written it inside the step. This module keeps bone-name resolution, damping, and the idle-saccade
 * schedule free of Three so the numbers are testable; the view just multiplies the returned euler into each
 * bone's rest quaternion.
 */

export const EYE_YAW_LIMIT = 0.35
export const EYE_PITCH_LIMIT = 0.25
export const HEAD_YAW_LIMIT = 0.2
export const HEAD_PITCH_LIMIT = 0.12
export const GAZE_DAMPING = 10
export const SACCADE_MIN_MS = 400
export const SACCADE_MAX_MS = 2200
export const SACCADE_RANGE = 0.4

/** Candidate bone names, legacy lists verbatim. The eyes win over the merged 両目 bone. */
export const GAZE_BONE_CANDIDATES = {
  leftEye: ['左目', 'eye_L', 'EyeLeft', 'LeftEye'],
  rightEye: ['右目', 'eye_R', 'EyeRight', 'RightEye'],
  bothEyes: ['両目', 'Eyes'],
  head: ['頭', 'head', 'Head'],
} as const

export interface GazeBoneNames {
  /** Bones to rotate by the full eye offset (either the pair, or the merged eyes bone). */
  eyes: string[]
  /** Bone to rotate by the reduced head offset, when present. */
  head?: string
}

/** Resolve which bones this rig has, preferring the individual eyes over 両目 (gaze.ts:47-58). */
export function resolveGazeBones(boneNames: Iterable<string>): GazeBoneNames {
  const names = new Set(boneNames)
  const pick = (candidates: readonly string[]) => candidates.find(name => names.has(name))
  const left = pick(GAZE_BONE_CANDIDATES.leftEye)
  const right = pick(GAZE_BONE_CANDIDATES.rightEye)
  const eyes = [left, right].filter((name): name is string => name !== undefined)
  if (eyes.length > 0) {
    return {
      eyes,
      ...(pick(GAZE_BONE_CANDIDATES.head) !== undefined
        ? {
            head: pick(GAZE_BONE_CANDIDATES.head)!,
          }
        : {}),
    }
  }
  const both = pick(GAZE_BONE_CANDIDATES.bothEyes)
  return both !== undefined
    ? {
        eyes: [both],
        ...(pick(GAZE_BONE_CANDIDATES.head) !== undefined
          ? {
              head: pick(GAZE_BONE_CANDIDATES.head)!,
            }
          : {}),
      }
    : { eyes: [] }
}

export interface GazeOffset {
  x: number
  y: number
}

const clampUnitValue = (value: number) => Math.min(1, Math.max(-1, value))

/** Frame-rate-independent exponential damping toward a desired offset. */
export function dampGaze(current: GazeOffset, desired: GazeOffset, delta: number): GazeOffset {
  const rate = 1 - Math.exp(-GAZE_DAMPING * delta)
  return {
    x: current.x + (desired.x - current.x) * rate,
    y: current.y + (desired.y - current.y) * rate,
  }
}

/**
 * Where the gaze wants to point this frame, given mode, pointer stream, and (for `none`) the zero target.
 * `mouseTracking` off demotes `pointer` mode to idle saccades — the legacy fallback behavior.
 */
export function desiredGaze(input: {
  mode: 'none' | 'pointer' | 'camera' | 'target'
  pointer?: GazeOffset
  target?: GazeOffset
  mouseTracking: boolean
  saccade: GazeOffset
}): GazeOffset {
  switch (input.mode) {
    case 'none':
    case 'camera':
      return { x: 0, y: 0 }
    case 'target':
      return input.target ?? { x: 0, y: 0 }
    case 'pointer':
      if (!input.mouseTracking)
        return input.saccade
      return input.pointer ?? { x: 0, y: 0 }
  }
}

/** Euler yaw/pitch (radians) an offset produces for one driver — eyes or head. */
export function gazeEuler(offset: GazeOffset, limits: { yaw: number, pitch: number }): { yaw: number, pitch: number } {
  return {
    yaw: clampUnitValue(offset.x) * limits.yaw,
    pitch: clampUnitValue(offset.y) * limits.pitch,
  }
}

export const EYE_LIMITS = { yaw: EYE_YAW_LIMIT, pitch: EYE_PITCH_LIMIT }
export const HEAD_LIMITS = { yaw: HEAD_YAW_LIMIT, pitch: HEAD_PITCH_LIMIT }

export interface SaccadeStep {
  saccade: GazeOffset
  /** Milliseconds until the next dart. */
  nextInMs: number
}

/** Advance the idle-saccade clock; darts land within ±0.4 on 400–2200 ms (gaze.ts model). */
export function advanceSaccade(saccade: GazeOffset, nextInMs: number, deltaMs: number, rng: () => number = Math.random): SaccadeStep {
  const remaining = nextInMs - deltaMs
  if (remaining > 0)
    return { saccade, nextInMs: remaining }
  return {
    saccade: {
      x: rng() * 2 * SACCADE_RANGE - SACCADE_RANGE,
      y: rng() * 2 * SACCADE_RANGE - SACCADE_RANGE,
    },
    nextInMs: rng() * (SACCADE_MAX_MS - SACCADE_MIN_MS) + SACCADE_MIN_MS,
  }
}
