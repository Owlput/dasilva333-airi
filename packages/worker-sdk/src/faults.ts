/**
 * The worker fault vocabulary.
 *
 * A fault is a **plain object**, not an `Error`, because it has to survive
 * `structuredClone` on its way out of a worker. Engine errors such as
 * `GPUPipelineError` or web-spec `DOMException`s do not clone, so every failure
 * crossing the boundary is normalized into this shape first. Callers on the far
 * side get it wrapped back into an `Error` subclass so `throw` / `instanceof` /
 * stack traces behave normally.
 *
 * Deliberately tiny: `name` carries the classification (the inference layer
 * keys OOM and device-loss handling off names like `GPUOutOfMemoryError`), and
 * `message` carries the human text. Anything richer belongs to the consumer.
 */

/** A failure that has crossed (or is about to cross) a worker boundary. */
export interface WorkerFault {
  readonly name: string
  readonly message: string
}

/** A generic fault, for failures with no better identity. */
const UNKNOWN_FAULT: WorkerFault = Object.freeze({ name: 'Error', message: 'unknown worker fault' })

/**
 * Whether a value is already a fault.
 *
 * Use when:
 * - Normalizing at a boundary, so an already-normalized fault is passed through
 *   instead of being re-wrapped (normalization must be idempotent).
 *
 * Note: an `Error` is never a fault, even though it carries `name` and
 * `message`. Telling them apart is the whole job — an `Error` is exactly what
 * must not cross the transport, while a fault is what must.
 */
export function isWorkerFault(value: unknown): value is WorkerFault {
  if (value == null || typeof value !== 'object' || value instanceof Error)
    return false
  try {
    const candidate = value as { name?: unknown, message?: unknown }
    return typeof candidate.name === 'string' && typeof candidate.message === 'string'
  }
  catch {
    // A getter threw; that is not a fault, it is a value to be described.
    return false
  }
}

/**
 * Normalize anything thrown into a {@link WorkerFault}.
 *
 * Use when:
 * - A handler failed and the result is about to cross the transport.
 *
 * Expects:
 * - Nothing. `undefined`, strings, `Error`s, partial objects and objects whose
 *   getters throw are all accepted.
 *
 * Returns:
 * - The input unchanged when it is already a fault; otherwise a plain,
 *   clone-safe object. Never throws.
 */
export function toWorkerFault(error: unknown): WorkerFault {
  if (isWorkerFault(error))
    return error

  try {
    if (typeof error === 'string')
      return { name: 'Error', message: error }

    if (error instanceof Error)
      return { name: error.name || 'Error', message: error.message }

    if (error != null && typeof error === 'object') {
      // Partial Error-likes: `{ name, message }` from another realm, or a
      // DOMException-shaped object. Read defensively — a getter can throw.
      const candidate = error as { name?: unknown, message?: unknown }
      const name = candidate.name
      const message = candidate.message
      if (typeof name === 'string' && typeof message === 'string')
        return { name: name || 'Error', message }
    }
  }
  catch {
    // Reading the value threw; fall through to the generic description.
  }

  return {
    name: 'Error',
    message: describe(error),
  }
}

/** `String(value)`, minus the values whose `toString` also throws. */
function describe(value: unknown): string {
  try {
    const text = String(value)
    return text.length > 0
      ? text
      : UNKNOWN_FAULT.message
  }
  catch {
    return UNKNOWN_FAULT.message
  }
}

/**
 * The `Error` a caller sees when a worker operation fails.
 *
 * `name` is taken from the fault rather than set to `'WorkerFaultError'`, so
 * classification code that matches engine names keeps working; the class
 * identity stays available through `instanceof`.
 */
export class WorkerFaultError extends Error {
  /** The normalized fault this error was built from. Clone-safe. */
  readonly fault: WorkerFault

  constructor(fault: WorkerFault) {
    super(fault.message)
    this.fault = fault
    this.name = fault.name
  }
}

/**
 * Wrap a fault in an `Error`, preserving an existing {@link WorkerFaultError}.
 *
 * Use when:
 * - A rejection reaches the client and needs to leave as something throwable.
 */
export function toWorkerFaultError(value: unknown): WorkerFaultError {
  return value instanceof WorkerFaultError
    ? value
    : new WorkerFaultError(toWorkerFault(value))
}

/** Whether a value is an abort, which callers must handle as cancellation. */
export function isAbortLike(value: unknown): boolean {
  return value instanceof Error && value.name === 'AbortError'
}

/**
 * Turn an abort reason into the `Error` a caller should catch.
 *
 * Use when:
 * - A request was cancelled by its caller. Cancellation is not a worker fault,
 *   so it must not leave as a {@link WorkerFaultError} — `instanceof` is how a
 *   consumer tells "I asked to stop" from "the engine broke".
 *
 * Expects:
 * - Anything a `signal.reason` can hold, including a bare `DOMException` (which
 *   does not extend `Error` in every runtime).
 *
 * Returns:
 * - The reason itself when it is an `Error`; otherwise an `Error` named
 *   `AbortError`, carrying the reason's message when it has one.
 */
export function toAbortError(reason: unknown): Error {
  if (reason instanceof Error)
    return reason

  const message = typeof reason === 'object' && reason != null && typeof (reason as { message?: unknown }).message === 'string'
    ? (reason as { message: string }).message
    : 'worker-sdk: call aborted'

  const error = new Error(message)
  error.name = 'AbortError'
  return error
}
