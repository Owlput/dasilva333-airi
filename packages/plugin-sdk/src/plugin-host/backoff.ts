/**
 * §9.3 — CLIENT hygiene utilities: reconnection uses exponential backoff and
 * clients are not recreated in a loop. This is deliberately NOT hub/platform
 * code (the hub never reconnects); it is the discipline a well-behaved bridge
 * client follows. Zero `node:` imports so it is usable from every runtime
 * (§5.5).
 */

/** Delay before the `attempt`-th consecutive reconnect (attempt is 1-based). */
export function nextBackoffDelay(attempt: number, { baseMs = 250, factor = 2, maxMs = 8000 }: { baseMs?: number, factor?: number, maxMs?: number } = {}): number {
  const exp = Math.max(1, Math.trunc(attempt))
  return Math.min(baseMs * (factor ** (exp - 1)), maxMs)
}

/**
 * A schedule tracker: `next()` yields growing delays while the client stays
 * down; `reset()` on a successful connection restarts the growth — established
 * rule: backoff punishes consecutive failures, not history.
 */
export function createBackoffSchedule(opts: { baseMs?: number, factor?: number, maxMs?: number } = {}) {
  let failures = 0
  return {
    next(): number {
      failures += 1
      return nextBackoffDelay(failures, opts)
    },
    reset(): void {
      failures = 0
    },
    get failures(): number {
      return failures
    },
  }
}
