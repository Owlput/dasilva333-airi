// §9.3 — CLIENT hygiene utilities: reconnection uses exponential backoff and
// clients are not recreated in a loop. This is deliberately NOT hub/platform
// code (the hub never reconnects); it is the discipline a well-behaved bridge
// client follows, shared by the web mock peer and the real process peer.
// Zero `node:` imports so it is usable from every runtime (§5.5).

/** Delay before `attempt`-th consecutive reconnect (attempt 1-based). */
export function nextBackoffDelay(attempt, { baseMs = 250, factor = 2, maxMs = 8000 } = {}) {
  const exp = Math.max(1, Math.trunc(attempt))
  return Math.min(baseMs * (factor ** (exp - 1)), maxMs)
}

/**
 * A schedule tracker: `next()` yields growing delays while the client stays
 * down; `reset()` on a successful connection restarts the growth — the
 * established rule that backoff punishes consecutive failures, not history.
 */
export function createBackoffSchedule(opts = {}) {
  let failures = 0
  return {
    next() {
      failures += 1
      return nextBackoffDelay(failures, opts)
    },
    reset() {
      failures = 0
    },
    get failures() {
      return failures
    },
  }
}
