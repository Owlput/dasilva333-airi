/**
 * Gaze math (mmd/gaze.ts): bone resolution, damping, mode routing, and the idle-saccade clock.
 *
 * A gaze controller is invisible when it works and glaring when it does not (cross-eyed idle, head spinning
 * past its limits), and every one of those failures is arithmetic the view merely applies — so all of it is
 * asserted here, over plain objects, with a seeded rng.
 */
import { describe, expect, it } from 'vitest'

import {
  advanceSaccade,
  dampGaze,
  desiredGaze,
  EYE_LIMITS,
  EYE_PITCH_LIMIT,
  EYE_YAW_LIMIT,
  GAZE_DAMPING,
  gazeEuler,
  HEAD_LIMITS,
  resolveGazeBones,
  SACCADE_MAX_MS,
  SACCADE_MIN_MS,
  SACCADE_RANGE,
} from './gaze'

describe('resolveGazeBones', () => {
  it('prefers the individual eye pair over the merged 両目 bone', () => {
    const resolved = resolveGazeBones(['両目', '左目', '右目', '頭'])
    expect(resolved.eyes).toEqual(['左目', '右目'])
    expect(resolved.head).toBe('頭')
  })

  it('falls back to 両目 only when no individual eye exists', () => {
    expect(resolveGazeBones(['両目', '頭']).eyes).toEqual(['両目'])
  })

  it('accepts one lone eye (the offset drives the bone that exists)', () => {
    expect(resolveGazeBones(['eye_L']).eyes).toEqual(['eye_L'])
  })

  it('returns no eyes for a rig without any candidate', () => {
    expect(resolveGazeBones(['中心', '上半身']).eyes).toEqual([])
  })

  it('omits head when the rig has none', () => {
    expect(resolveGazeBones(['左目', '右目']).head).toBeUndefined()
  })
})

describe('dampGaze', () => {
  it('is frame-rate independent: two half-steps beat one full step only slightly', () => {
    const one = dampGaze({ x: 0, y: 0 }, { x: 1, y: 1 }, 0.1)
    const halves = dampGaze(dampGaze({ x: 0, y: 0 }, { x: 1, y: 1 }, 0.05), { x: 1, y: 1 }, 0.05)
    expect(one.x).toBeCloseTo(halves.x, 5)
  })

  it('moves a known fraction per second (exponential, rate = 1 - e^-10Δ)', () => {
    const step = dampGaze({ x: 0, y: 0 }, { x: 1, y: 1 }, 1 / 60)
    expect(step.x).toBeCloseTo(1 - Math.exp(-GAZE_DAMPING / 60))
  })

  it('zero delta does not move', () => {
    expect(dampGaze({ x: 0.5, y: 0.5 }, { x: 1, y: 0 }, 0)).toEqual({ x: 0.5, y: 0.5 })
  })
})

describe('desiredGaze mode routing', () => {
  it('camera and none aim straight ahead', () => {
    expect(desiredGaze({
      mode: 'none',
      mouseTracking: true,
      saccade: { x: 1, y: 1 },
    })).toEqual({ x: 0, y: 0 })
    expect(desiredGaze({
      mode: 'camera',
      pointer: { x: 1, y: 1 },
      mouseTracking: true,
      saccade: { x: 1, y: 1 },
    })).toEqual({ x: 0, y: 0 })
  })

  it('target mode reads the cue target', () => {
    expect(desiredGaze({
      mode: 'target',
      target: { x: 0.3, y: -0.2 },
      mouseTracking: false,
      saccade: { x: 9, y: 9 },
    })).toEqual({ x: 0.3, y: -0.2 })
  })

  it('pointer with tracking follows the pointer stream', () => {
    expect(desiredGaze({
      mode: 'pointer',
      pointer: { x: 0.9, y: 0.1 },
      mouseTracking: true,
      saccade: { x: 0, y: 0 },
    })).toEqual({ x: 0.9, y: 0.1 })
  })

  it('pointer without tracking demotes to idle saccades (the legacy fallback)', () => {
    expect(desiredGaze({
      mode: 'pointer',
      pointer: { x: 0.9, y: 0.1 },
      mouseTracking: false,
      saccade: { x: 0.2, y: 0.3 },
    })).toEqual({ x: 0.2, y: 0.3 })
  })
})

describe('gazeEuler', () => {
  it('scales a unit offset to each driver’s limits and clamps beyond it', () => {
    expect(gazeEuler({ x: 1, y: 1 }, EYE_LIMITS)).toEqual({ yaw: EYE_YAW_LIMIT, pitch: EYE_PITCH_LIMIT })
    expect(gazeEuler({ x: 5, y: -5 }, HEAD_LIMITS)).toEqual({ yaw: HEAD_LIMITS.yaw, pitch: -HEAD_LIMITS.pitch })
  })

  it('keeps the head narrower than the eyes (eyes roll, the head turns modestly)', () => {
    expect(HEAD_LIMITS.yaw).toBeLessThan(EYE_LIMITS.yaw)
    expect(HEAD_LIMITS.pitch).toBeLessThan(EYE_LIMITS.pitch)
  })
})

describe('advanceSaccade', () => {
  const rng = () => 0.5

  it('counts down without moving', () => {
    const step = advanceSaccade({ x: 0.1, y: 0.1 }, 1000, 400, rng)
    expect(step.saccade).toEqual({ x: 0.1, y: 0.1 })
    expect(step.nextInMs).toBe(600)
  })

  it('darts on expiry, landing within the configured range', () => {
    // rng = 0.5 lands exactly on 0 for the dart itself and mid-interval for the next clock.
    const step = advanceSaccade({ x: 0.1, y: 0.1 }, 100, 400, rng)
    expect(step.saccade).toEqual({ x: 0, y: 0 })
    expect(step.nextInMs).toBe((SACCADE_MIN_MS + SACCADE_MAX_MS) / 2)
    // Extremes of the rng stay inside ±SACCADE_RANGE.
    const high = advanceSaccade({ x: 0, y: 0 }, 0, 0, () => 1)
    expect(high.saccade.x).toBeCloseTo(SACCADE_RANGE)
    const low = advanceSaccade({ x: 0, y: 0 }, 0, 0, () => 0)
    expect(low.saccade.y).toBeCloseTo(-SACCADE_RANGE)
  })

  it('redraws the interval inside 400–2200 ms for any rng', () => {
    for (const value of [0, 0.25, 0.5, 0.75, 1]) {
      const step = advanceSaccade({ x: 0, y: 0 }, 0, 1, () => value)
      expect(step.nextInMs).toBeGreaterThanOrEqual(SACCADE_MIN_MS)
      expect(step.nextInMs).toBeLessThanOrEqual(SACCADE_MAX_MS)
    }
  })
})
