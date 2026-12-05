/**
 * Internal helper: fold several abort signals into one.
 *
 * Only the transports use this. Two signals matter per call: the caller's, and
 * the connection's own (aborted when the worker dies so an in-flight call cannot
 * hang forever).
 */

/**
 * Combine abort signals into a single signal that aborts with the first reason.
 *
 * Expects:
 * - Zero or more signals, any of which may be `undefined`.
 *
 * Returns:
 * - A signal that never aborts (when given nothing), the caller's own signal
 *   (when given one), or a combined signal.
 */
export function linkSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const present = signals.filter((signal): signal is AbortSignal => signal != null)

  if (present.length === 0)
    return new AbortController().signal

  if (present.length === 1)
    return present[0]

  // `AbortSignal.any` is the right primitive and leaks nothing. It is missing on
  // older WebKit (Safari < 17.4), where the mobile stage still runs, so keep the
  // manual fold as a fallback rather than dropping signal combination.
  if (typeof AbortSignal.any === 'function')
    return AbortSignal.any(present)

  const controller = new AbortController()
  for (const signal of present) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return controller.signal
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
  }
  return controller.signal
}
