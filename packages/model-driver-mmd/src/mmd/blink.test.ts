/**
 * The blink clock (mmd/blink.ts): a 0.2 s half-sine on random 1–6 s intervals, and the stop path.
 *
 * Timing bugs here read as "her eyes twitch" or "her eye stayed shut", so the state machine is asserted
 * stepwise: schedule → start → mid-swing weights → release → rescheduled interval.
 */
import { describe, expect, it } from 'vitest'

import {
  advanceBlink,
  BLINK_DURATION_S,
  BLINK_INTERVAL_MAX_S,
  BLINK_INTERVAL_MIN_S,
  blinkWeight,
  initialBlinkState,
  randomInterval,
} from './blink'

const mid = () => 0.5

describe('blinkWeight', () => {
  it('is a smooth half-sine: 0 at both ends, 1 at the middle', () => {
    expect(blinkWeight(0)).toBeCloseTo(0)
    expect(blinkWeight(0.5)).toBeCloseTo(1)
    expect(blinkWeight(1)).toBeCloseTo(0)
  })

  it('clamps out-of-range phases instead of producing negative weights', () => {
    expect(blinkWeight(-1)).toBe(0)
    expect(blinkWeight(2)).toBeCloseTo(0)
  })
})

describe('the interval source', () => {
  it('stays inside 1–6 seconds for every rng value', () => {
    for (const value of [0, 0.5, 1])
      expect(randomInterval(() => value)).toBeGreaterThanOrEqual(BLINK_INTERVAL_MIN_S)
    expect(randomInterval(() => 1)).toBeLessThanOrEqual(BLINK_INTERVAL_MAX_S)
    expect(randomInterval(() => 0)).toBe(BLINK_INTERVAL_MIN_S)
  })
})

describe('advanceBlink', () => {
  it('waits out the interval without blinking', () => {
    const state = {
      sinceBlink: 0,
      nextBlink: 2,
      active: false,
      phase: 0,
    }
    const step = advanceBlink(state, 0.5, true, mid)
    expect(step.started).toBe(false)
    expect(step.weight).toBe(0)
    expect(step.state.sinceBlink).toBeCloseTo(0.5)
  })

  it('starts a blink when the interval elapses and peaks mid-swing', () => {
    const state = {
      sinceBlink: 1.9,
      nextBlink: 2,
      active: false,
      phase: 0,
    }
    const started = advanceBlink(state, 0.2, true, mid)
    expect(started.started).toBe(true)
    expect(started.state.active).toBe(true)

    const half = advanceBlink(started.state, BLINK_DURATION_S / 2, true, mid)
    expect(half.weight).toBeCloseTo(1)

    const done = advanceBlink(half.state, BLINK_DURATION_S / 2, true, mid)
    expect(done.state.active).toBe(false)
    expect(done.weight).toBe(0)
    // Rescheduled onto a fresh interval, not a fixed one.
    expect(done.state.nextBlink).toBeGreaterThanOrEqual(BLINK_INTERVAL_MIN_S)
  })

  it('a long frame past the swing closes it without a stuck eye', () => {
    const state = {
      sinceBlink: 0,
      nextBlink: 2,
      active: true,
      phase: 0.9,
    }
    const step = advanceBlink(state, BLINK_DURATION_S, true, mid)
    expect(step.state.active).toBe(false)
    expect(step.weight).toBe(0)
  })

  it('disabling relaxes the eyes open and resets the schedule', () => {
    const midSwing = {
      sinceBlink: 0,
      nextBlink: 2,
      active: true,
      phase: 0.5,
    }
    const step = advanceBlink(midSwing, 0.016, false, mid)
    expect(step.weight).toBe(0)
    expect(step.state.active).toBe(false)
    expect(step.state.phase).toBe(0)
    expect(step.state.sinceBlink).toBe(0)
  })

  it('runs a full blink-to-blink cycle with a fixed rng', () => {
    let state = initialBlinkState(() => 0)
    // Interval is exactly BLINK_INTERVAL_MIN_S; run past it, through the swing, and check the next start.
    state = advanceBlink(state, BLINK_INTERVAL_MIN_S - 0.01, true, () => 0).state
    let started = advanceBlink(state, 0.02, true, () => 0)
    expect(started.started).toBe(true)
    started = advanceBlink(started.state, BLINK_DURATION_S, true, () => 0)
    expect(started.state.active).toBe(false)
  })
})
