/**
 * The serve shell: turn a runtime's operation table into a servable worker.
 *
 * Three policies live here, and nowhere else:
 *
 * 1. **Fail at boot, not on the first request.** A runtime that is missing a
 *    handler the contract declares (or carries one the contract does not) is a
 *    programming error. `serveWorker` rejects it immediately, so the worker
 *    never comes up in a half-servable state.
 * 2. **Prime once.** The first `worker:prime` runs the runtime's `prime` hook and
 *    answers with the capability list; later ones are idempotent. A failed prime
 *    is not cached — the next attempt retries it.
 * 3. **Faults leave as plain objects.** Every rejection is normalized before it
 *    crosses the transport, because engine errors are frequently not
 *    structured-cloneable.
 */

import type { PrimeEnv, PrimeRequest, PrimeResult, RuntimeOps, WorkerContract } from './contract'
import type { ServeConnection } from './transport/types'

import { isStreamOp, opEventId, opNames, PRIME_EVENT_ID } from './contract'
import { toWorkerFault } from './faults'

/** What a runtime is, before it becomes a served worker. */
export interface WorkerRuntime<C extends WorkerContract> {
  contract: C
  /**
   * Runs once, before the first request is answered.
   *
   * Use when:
   * - The worker needs to adopt configuration (a device preference, a feature
   *   flag) that must be applied before any operation runs.
   *
   * Note: this is the *handshake*, not the model load. Costly preparation
   * belongs to an operation, so a primed-and-idle worker stays cheap.
   */
  prime?: (env: PrimeEnv) => void | Promise<void>
  /** One handler per operation declared by `contract`. */
  ops: RuntimeOps<C>
}

export interface ServedWorker {
  /** What this worker reports at prime time; also what a client gates calls on. */
  readonly capabilities: PrimeResult
  /** Unregister every handler. The connection itself stays open. */
  dispose: () => void
}

/**
 * Serve a worker runtime over a connection.
 *
 * Use when:
 * - Writing a worker entry. The entry is this call plus the runtime.
 *
 * Expects:
 * - `runtime.ops` to match `runtime.contract.ops` exactly, and
 *   `runtime.prime` (if given) not to depend on any request having run.
 *
 * Returns:
 * - The {@link ServedWorker}: its capability report and a `dispose`.
 *
 * Throws:
 * - `TypeError` when the handler table and the contract disagree.
 */
export function serveWorker<C extends WorkerContract>(
  runtime: WorkerRuntime<C>,
  connection: ServeConnection,
): ServedWorker {
  const { contract } = runtime
  const names = opNames(contract)
  const declared = new Set(names)
  const served = runtime.ops as Record<string, unknown>

  const missing = names.filter(name => typeof served[name] !== 'function')
  if (missing.length > 0) {
    throw new TypeError(
      `worker-sdk: "${contract.kind}" declares ${missing.join(', ')} but the runtime has no handler for ${missing.length === 1
        ? 'it'
        : 'them'}`,
    )
  }

  const extra = Object.keys(served).filter(name => !declared.has(name))
  if (extra.length > 0) {
    throw new TypeError(
      `worker-sdk: "${contract.kind}" runtime has handlers the contract does not declare: ${extra.join(', ')}`,
    )
  }

  const capabilities: PrimeResult = Object.freeze({
    kind: contract.kind,
    ops: Object.freeze([...names]),
  })

  let primePromise: Promise<void> | null = null
  function ensurePrimed(config: unknown): Promise<void> {
    if (!primePromise) {
      primePromise = (async () => {
        await runtime.prime?.({ config })
      })().catch((error) => {
        // A failed prime is not a settled prime: let the next handshake retry.
        primePromise = null
        throw error
      })
    }
    return primePromise
  }

  const disposers: Array<() => void> = []

  disposers.push(connection.handle(PRIME_EVENT_ID, async (request) => {
    const primeRequest = (request ?? {}) as Partial<PrimeRequest>
    if (primeRequest.kind !== contract.kind) {
      throw toWorkerFault(new Error(
        `worker-sdk: this worker serves "${contract.kind}", not "${String(primeRequest.kind)}"`,
      ))
    }

    try {
      await ensurePrimed(primeRequest.config)
    }
    catch (error) {
      throw toWorkerFault(error)
    }

    return capabilities
  }))

  for (const name of names) {
    const eventId = opEventId(contract.kind, name)
    const handler = served[name]

    if (isStreamOp(contract.ops[name])) {
      const stream = handler as (request: unknown, opContext: { signal: AbortSignal }) => AsyncIterable<unknown>
      disposers.push(connection.handleStream(eventId, (request, handlerContext) => {
        return (async function* servedStream() {
          try {
            yield* stream(request, handlerContext)
          }
          catch (error) {
            throw toWorkerFault(error)
          }
        })()
      }))
    }
    else {
      const unary = handler as (request: unknown, opContext: { signal: AbortSignal }) => unknown
      disposers.push(connection.handle(eventId, async (request, handlerContext) => {
        try {
          return await unary(request, handlerContext)
        }
        catch (error) {
          throw toWorkerFault(error)
        }
      }))
    }
  }

  return {
    capabilities,
    dispose() {
      while (disposers.length > 0)
        disposers.pop()?.()
      primePromise = null
    },
  }
}
