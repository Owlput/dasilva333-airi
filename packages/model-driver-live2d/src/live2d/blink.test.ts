/**
 * Blink timing, pinned.
 *
 * The numbers here are the ones a user notices when they move: a blink that is too slow reads as a model falling
 * asleep, and one that starts on the frame the previous one ends never looks open. Every case drives the state machine
 * with explicit deltas, so the suite is a clock, not a sleep.
 */
import { describe, expect, it } from 'vitest'

import {
  BLINK_HALF_MS,
  BLINK_MAX_DELAY_MS,
  BLINK_MIN_DELAY_MS,
  createBlink,
  resetBlink,
  stepBlink,
} from './blink'

/** A random source that always answers the low end, so the first blink is exactly `BLINK_MIN_DELAY_MS` away. */
const lowest = () => 0

describe('live2d blink', () => {
  it('waits out the delay, then starts closing without shutting the eyes on that frame', () => {
    const blink = createBlink(lowest)
    expect(blink.delayMs).toBe(BLINK_MIN_DELAY_MS)

    expect(stepBlink(blink, 1_000, 1, 1, lowest)).toEqual({ eyeLOpen: 1, eyeROpen: 1 })
    expect(blink.phase).toBe('idle')

    const started = stepBlink(blink, BLINK_MIN_DELAY_MS, 1, 1, lowest)
    expect(blink.phase).toBe('closing')
    expect(started).toEqual({ eyeLOpen: 1, eyeROpen: 1 })
  })

  it('closes over one half and opens over the other, ending where it began', () => {
    const blink = createBlink(lowest)
    stepBlink(blink, BLINK_MIN_DELAY_MS, 1, 1, lowest)

    // `easeOut` on the way shut: halfway through the close the eyes are most of the way there already.
    const halfwayClosed = stepBlink(blink, BLINK_HALF_MS / 2, 1, 1, lowest)
    expect(halfwayClosed.eyeLOpen).toBeCloseTo(0.25, 6)

    const shut = stepBlink(blink, BLINK_HALF_MS / 2, 1, 1, lowest)
    expect(shut).toEqual({ eyeLOpen: 0, eyeROpen: 0 })
    expect(blink.phase).toBe('opening')

    // `easeIn` on the way back out: the mirror image, so the blink is symmetric in shape rather than in speed.
    const halfwayOpen = stepBlink(blink, BLINK_HALF_MS / 2, 1, 1, lowest)
    expect(halfwayOpen.eyeLOpen).toBeCloseTo(0.25, 6)

    const open = stepBlink(blink, BLINK_HALF_MS / 2, 1, 1, lowest)
    expect(open).toEqual({ eyeLOpen: 1, eyeROpen: 1 })
    expect(blink.phase).toBe('idle')
    expect(blink.delayMs).toBe(BLINK_MIN_DELAY_MS)
  })

  it('is a multiplier on the face, so a half-lidded expression blinks from half-closed', () => {
    const blink = createBlink(lowest)
    stepBlink(blink, BLINK_MIN_DELAY_MS, 0.4, 0.4, lowest)

    const closing = stepBlink(blink, BLINK_HALF_MS / 2, 0.4, 0.4, lowest)
    expect(closing.eyeLOpen).toBeCloseTo(0.1, 6)
    expect(closing.eyeROpen).toBeCloseTo(0.1, 6)

    stepBlink(blink, BLINK_HALF_MS / 2, 0.4, 0.4, lowest)
    stepBlink(blink, BLINK_HALF_MS, 0.4, 0.4, lowest)
    // Back where the face was, not to a wide-open 1.
    expect(stepBlink(blink, 1, 0.4, 0.4, lowest)).toEqual({ eyeLOpen: 0.4, eyeROpen: 0.4 })
  })

  it('survives a long frame instead of jamming a phase', () => {
    const blink = createBlink(lowest)
    stepBlink(blink, BLINK_MIN_DELAY_MS, 1, 1, lowest)

    // One 250 ms frame — the pipeline's own clamp — finishes the close and starts the open.
    stepBlink(blink, 250, 1, 1, lowest)
    expect(blink.phase).toBe('opening')

    for (let frame = 0; frame < 12; frame += 1)
      stepBlink(blink, 250, 1, 1, lowest)
    expect(blink.phase).toBe('idle')
  })

  it('keeps the delay inside the documented window', () => {
    const low = createBlink(() => 0)
    const high = createBlink(() => 1)
    expect(low.delayMs).toBe(BLINK_MIN_DELAY_MS)
    expect(high.delayMs).toBe(BLINK_MAX_DELAY_MS)
  })

  it('forgets a blink in progress when it is reset', () => {
    const blink = createBlink(lowest)
    stepBlink(blink, BLINK_MIN_DELAY_MS, 1, 1, lowest)
    stepBlink(blink, BLINK_HALF_MS / 2, 1, 1, lowest)

    resetBlink(blink, lowest)
    expect(blink.phase).toBe('idle')
    expect(blink.progress).toBe(0)
    expect(blink.delayMs).toBe(BLINK_MIN_DELAY_MS)
  })
})
