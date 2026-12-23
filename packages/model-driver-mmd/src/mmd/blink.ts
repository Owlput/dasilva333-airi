/**
 * Pure blink model: a 0.2 s sine on random 1–6 s intervals, advanced by frame deltas.
 *
 * Ported from `packages/stage-ui-mmd/src/composables/mmd/blink.ts` (same numbers as the VRM renderer's blink)
 * and written as a state machine over plain numbers so its timing is testable without a mesh: `advanceBlink`
 * returns the next state plus the weight to write to the blink morph.
 */

export const BLINK_DURATION_S = 0.2
export const BLINK_INTERVAL_MIN_S = 1
export const BLINK_INTERVAL_MAX_S = 6

export interface BlinkState {
  /** Seconds since the last blink finished. */
  sinceBlink: number
  /** When the next blink starts (seconds from its predecessor's end). */
  nextBlink: number
  /** Whether a blink is mid-swing. */
  active: boolean
  /** 0..1 position within the current swing. */
  phase: number
}

export function initialBlinkState(rng: () => number = Math.random): BlinkState {
  return {
    sinceBlink: 0,
    nextBlink: randomInterval(rng),
    active: false,
    phase: 0,
  }
}

export function randomInterval(rng: () => number = Math.random): number {
  return rng() * (BLINK_INTERVAL_MAX_S - BLINK_INTERVAL_MIN_S) + BLINK_INTERVAL_MIN_S
}

/** The blink morph weight for a swing position: up and down on a half sine, so the seam is smooth. */
export function blinkWeight(phase: number): number {
  const t = phase < 0
    ? 0
    : phase > 1
      ? 1
      : phase
  return Math.sin(Math.PI * t)
}

export interface BlinkStep {
  state: BlinkState
  /** Weight to write this frame (0 when nothing is happening — still worth writing so a manual blink releases). */
  weight: number
  /** True on the frame a blink started, for diagnostics. */
  started: boolean
}

/**
 * Advance one frame. `enabled` false (the auto-blink setting) relaxes the eyes open and resets the schedule,
 * matching the legacy composable's stop path.
 */
export function advanceBlink(state: BlinkState, delta: number, enabled: boolean, rng: () => number = Math.random): BlinkStep {
  if (!enabled) {
    return {
      state: {
        ...initialBlinkState(rng),
        sinceBlink: 0,
      },
      weight: 0,
      started: false,
    }
  }

  if (state.active) {
    const phase = state.phase + delta / BLINK_DURATION_S
    if (phase >= 1) {
      return {
        state: {
          sinceBlink: 0,
          nextBlink: randomInterval(rng),
          active: false,
          phase: 0,
        },
        weight: 0,
        started: false,
      }
    }
    return {
      state: { ...state, phase },
      weight: blinkWeight(phase),
      started: false,
    }
  }

  const sinceBlink = state.sinceBlink + delta
  if (sinceBlink < state.nextBlink) {
    return {
      state: { ...state, sinceBlink },
      weight: 0,
      started: false,
    }
  }
  return {
    state: {
      ...state,
      sinceBlink: 0,
      active: true,
      phase: 0,
    },
    weight: 0,
    started: true,
  }
}
