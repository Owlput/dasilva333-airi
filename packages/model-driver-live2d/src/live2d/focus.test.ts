/**
 * Gaze mapping and drift.
 *
 * The mapping is the part that is easy to get subtly wrong and impossible to see in a screenshot: an inverted axis or a
 * rectangle that is normalized by the box half instead of the model half reads as "the head looks slightly the wrong
 * way", which nobody reports as a bug. The drift is here for its bounds — an eye target outside `[-1, 1]` clamps at
 * the model's parameter limit and stops moving.
 */
import { describe, expect, it } from 'vitest'

import {
  createSaccade,
  gazeAnchor,
  NEUTRAL_FOCUS,
  normalizePointerTarget,
  randomSaccadeInterval,
  stepFocus,
  stepSaccade,
} from './focus'

const box = { width: 400, height: 200 }

describe('live2d pointer mapping', () => {
  it('answers the centre for a pointer on the model, and the box edge for ±1', () => {
    expect(normalizePointerTarget({ x: 200, y: 100 }, box, { x: 200, y: 100 })).toEqual({ x: 0, y: 0 })
    expect(normalizePointerTarget({ x: 400, y: 100 }, box, { x: 200, y: 100 })).toEqual({ x: 1, y: 0 })
    expect(normalizePointerTarget({ x: 0, y: 100 }, box, { x: 200, y: 100 })).toEqual({ x: -1, y: 0 })
  })

  it('flips y, because the screen grows downward and the face grows upward', () => {
    expect(normalizePointerTarget({ x: 200, y: 0 }, box, { x: 200, y: 100 }).y).toBe(1)
    expect(normalizePointerTarget({ x: 200, y: 200 }, box, { x: 200, y: 100 }).y).toBe(-1)
  })

  it('measures from the model, not from the box centre', () => {
    // The model sits at the bottom of the box: a pointer at the box centre is *above* it.
    expect(normalizePointerTarget({ x: 200, y: 100 }, box, { x: 200, y: 180 }).y).toBeCloseTo(0.8, 6)
  })

  it('clamps a pointer captured outside the box', () => {
    expect(normalizePointerTarget({ x: 9_000, y: -9_000 }, box, { x: 200, y: 100 })).toEqual({ x: 1, y: 1 })
  })
})

describe('live2d gaze origin', () => {
  it('answers the fit centre when there is no offset', () => {
    expect(gazeAnchor({ x: 200, y: 300 }, { width: 400, height: 600 }, { x: 0, y: 0 })).toEqual({ x: 200, y: 300 })
  })

  it('moves the origin by a percentage of the model\'s drawn size', () => {
    // Eyes a quarter of the way up a 600 px model: -25 % of its height, which is 150 px above the centre.
    expect(gazeAnchor({ x: 200, y: 300 }, { width: 400, height: 600 }, { x: 0, y: -25 })).toEqual({ x: 200, y: 150 })
    expect(gazeAnchor({ x: 200, y: 300 }, { width: 400, height: 600 }, { x: 10, y: 0 })).toEqual({ x: 240, y: 300 })
  })

  it('changes which way the model looks, not only where it pivots', () => {
    const pointer = { x: 200, y: 150 }
    const box = { width: 400, height: 600 }
    // A pointer held at the eyes is "straight ahead" once the origin is the eyes, and "above" while it is the chest.
    expect(normalizePointerTarget(pointer, box, gazeAnchor({ x: 200, y: 300 }, { width: 400, height: 600 }, { x: 0, y: -25 })))
      .toEqual({ x: 0, y: 0 })
    expect(normalizePointerTarget(pointer, box, { x: 200, y: 300 }).y).toBeCloseTo(0.5, 6)
  })
})

describe('live2d gaze follow', () => {
  it('covers a fraction of the remaining distance per frame', () => {
    expect(stepFocus(NEUTRAL_FOCUS, { x: 1, y: -1 }, 0.5)).toEqual({ x: 0.5, y: -0.5 })
    expect(stepFocus({ x: 0.5, y: -0.5 }, { x: 1, y: -1 }, 0.5)).toEqual({ x: 0.75, y: -0.75 })
  })

  it('clamps the speed, so a stored 0 or 40 cannot freeze or teleport the gaze', () => {
    expect(stepFocus(NEUTRAL_FOCUS, { x: 1, y: 0 }, 0).x).toBeCloseTo(0.01, 6)
    expect(stepFocus(NEUTRAL_FOCUS, { x: 1, y: 0 }, 40).x).toBe(1)
  })
})

describe('live2d gaze drift', () => {
  it('picks a target immediately, then only when the interval has passed', () => {
    const saccade = createSaccade()
    // Each saccade draws four numbers: target x, target y, the interval bucket, then jitter inside the bucket.
    const sequence = [0.5, 0.5, 0.5, 0.5, 0.9, 0.9, 0.5, 0.5]
    const random = () => sequence.shift() ?? 0.5

    const first = stepSaccade(saccade, 0, random)
    expect(first).toEqual(saccade.target)

    // Before the interval, the same target comes back.
    const held = stepSaccade(saccade, 0.1, random)
    expect(held).toEqual(first)

    const next = stepSaccade(saccade, saccade.nextAt + 0.01, random)
    expect(next).not.toEqual(first)
  })

  it('keeps the drift inside the bias the face can actually reach', () => {
    const saccade = createSaccade()
    for (let index = 0; index < 200; index += 1) {
      const target = stepSaccade(saccade, index * 5, () => Math.random())
      expect(target.x).toBeGreaterThanOrEqual(-1)
      expect(target.x).toBeLessThanOrEqual(1)
      expect(target.y).toBeGreaterThanOrEqual(-1)
      // Looking down is biased away: a symmetric range makes an idle model stare at its own feet.
      expect(target.y).toBeLessThanOrEqual(0.7)
    }
  })

  it('answers an interval inside the table, in milliseconds', () => {
    for (let index = 0; index < 100; index += 1) {
      const interval = randomSaccadeInterval()
      expect(interval).toBeGreaterThanOrEqual(800)
      expect(interval).toBeLessThanOrEqual(4_800)
    }
  })

  it('restarts when the clock jumps backwards', () => {
    const saccade = createSaccade()
    stepSaccade(saccade, 100, () => 0.5)
    const rewound = stepSaccade(saccade, 5, () => 0)
    expect(rewound.x).toBe(-1)
  })
})
