/**
 * Auto blink, as a state machine.
 *
 * The library's own `CubismEyeBlink` only runs on a frame where no motion updated the eyes, and this driver's pipeline
 * writes the eyes itself, so blinking has to be driven here. The shape is the legacy renderer's, kept because the
 * timing is the part users notice: a 200 ms close, a 200 ms open, and 3-8 s between blinks.
 *
 * Kept free of the model so it can be tested without a WebGL context: `stepBlink` answers the two eye values, and the
 * caller writes them. `dt` is milliseconds — the driver's ticker knows its own delta, so the legacy renderer's
 * seconds-or-milliseconds heuristic (and its failure past a five second stall) has no reason to exist here.
 */

/** Which part of a blink the state machine is in. */
export type BlinkPhase = 'idle' | 'closing' | 'opening'

export interface BlinkState {
  phase: BlinkPhase
  /** Progress through the current phase, `0`..`1`. */
  progress: number
  /** Milliseconds left before the next blink. Only meaningful while `phase` is `'idle'`. */
  delayMs: number
  /** The eye values the blink started from, so it closes and reopens to whatever the face was doing. */
  startLeft: number
  startRight: number
}

/** How long one half of a blink takes. The legacy renderer used the same value for both halves. */
export const BLINK_HALF_MS = 200
export const BLINK_MIN_DELAY_MS = 3_000
export const BLINK_MAX_DELAY_MS = 8_000

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** A blink state, with the first blink 3-8 s away. */
export function createBlink(random: () => number = Math.random): BlinkState {
  return {
    phase: 'idle',
    progress: 0,
    delayMs: nextDelay(random),
    startLeft: 1,
    startRight: 1,
  }
}

function nextDelay(random: () => number): number {
  return BLINK_MIN_DELAY_MS + random() * (BLINK_MAX_DELAY_MS - BLINK_MIN_DELAY_MS)
}

/**
 * Advance one frame and answer the eye values to write.
 *
 * `baseLeft`/`baseRight` are what the face is doing without a blink: a blink is a multiplier on them, so an expression
 * that shuts the eyes keeps them shut and a motion's half-lidded look blinks from half-closed rather than popping open.
 */
export function stepBlink(
  state: BlinkState,
  dtMs: number,
  baseLeft: number,
  baseRight: number,
  random: () => number = Math.random,
): { eyeLOpen: number, eyeROpen: number } {
  const dt = Math.max(0, dtMs)
  if (state.phase === 'idle') {
    state.delayMs -= dt
    if (state.delayMs > 0) {
      return {
        eyeLOpen: clamp01(baseLeft),
        eyeROpen: clamp01(baseRight),
      }
    }

    state.phase = 'closing'
    state.progress = 0
    state.startLeft = clamp01(baseLeft)
    state.startRight = clamp01(baseRight)
    // The frame the blink starts on does not close anything yet: the first `closing` step does.
    return { eyeLOpen: state.startLeft, eyeROpen: state.startRight }
  }

  if (state.phase === 'closing') {
    state.progress = Math.min(1, state.progress + dt / BLINK_HALF_MS)
    const eased = 1 - (1 - state.progress) ** 2
    if (state.progress >= 1) {
      state.phase = 'opening'
      state.progress = 0
      return { eyeLOpen: 0, eyeROpen: 0 }
    }
    return {
      eyeLOpen: clamp01(state.startLeft * (1 - eased)),
      eyeROpen: clamp01(state.startRight * (1 - eased)),
    }
  }

  state.progress = Math.min(1, state.progress + dt / BLINK_HALF_MS)
  const eased = state.progress ** 2
  if (state.progress >= 1) {
    state.phase = 'idle'
    state.progress = 0
    state.delayMs = nextDelay(random)
    return { eyeLOpen: state.startLeft, eyeROpen: state.startRight }
  }
  return {
    eyeLOpen: clamp01(state.startLeft * eased),
    eyeROpen: clamp01(state.startRight * eased),
  }
}

/** Forget a blink in progress, so switching the setting off does not leave the eyes mid-shut. */
export function resetBlink(state: BlinkState, random: () => number = Math.random): void {
  state.phase = 'idle'
  state.progress = 0
  state.delayMs = nextDelay(random)
}
