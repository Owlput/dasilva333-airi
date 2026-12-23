/**
 * In-memory transport: the same lifecycle, no thread.
 *
 * Two jobs:
 * 1. It proves the seam is real. If the client and the shell only worked over
 *    Eventa, "transport-agnostic" would be a claim rather than a fact.
 * 2. It is the harness every suite in this package runs on — the whole
 *    lifecycle (prime, capability gate, cancellation, crash, restart) is
 *    exercised without a bundler, a `Worker`, or a stubbed global.
 *
 * Delivery is deferred by a microtask so callers cannot accidentally depend on
 * a synchronous return, which no real transport gives them.
 */

import type { WorkerFault } from '../faults'
import type { CallOptions, ClientConnection, ClientTransport, ServeConnection } from './types'

import { linkSignals } from './signal'

/**
 * A transport that runs `serve` in the same thread as the caller.
 *
 * `serve` is invoked once per spawned worker — so a restart test gets a fresh
 * runtime, exactly like a real respawn — and is handed the worker-side
 * connection to serve on.
 */
export interface InMemoryTransport extends ClientTransport {
  /** How many workers have been spawned (one per `connect()`). */
  readonly spawnCount: number
  /**
   * Simulate the live worker dying: device loss, an OOM kill, a module that
   * failed to evaluate. In-flight calls reject and fault listeners fire.
   */
  crash: (fault?: WorkerFault) => void
}

const CLOSED = new DOMException('worker-sdk: connection closed', 'AbortError')
const CANCELLED = new DOMException('worker-sdk: stream cancelled', 'AbortError')

/**
 * A promise that rejects when `signal` aborts, plus the cleanup that keeps it
 * from rejecting unobserved after the caller has already settled.
 */
function abortGate(signal: AbortSignal): { promise: Promise<never>, dispose: () => void } {
  let rejectGate: () => void = () => {}
  const promise = new Promise<never>((_resolve, reject) => {
    rejectGate = () => reject(signal.reason instanceof Error
      ? signal.reason
      : CLOSED)
  })
  if (signal.aborted)
    rejectGate()
  else
    signal.addEventListener('abort', rejectGate, { once: true })

  return {
    promise,
    dispose: () => signal.removeEventListener('abort', rejectGate),
  }
}

/**
 * Create an in-memory transport.
 *
 * Use when:
 * - Testing worker lifecycle, or running a worker's work in the calling thread.
 *
 * Expects:
 * - `serve` registers the worker's handlers on each connection it is given.
 *
 * Returns:
 * - A {@link InMemoryTransport} with crash injection and a spawn counter.
 */
export function createInMemoryTransport(serve: (connection: ServeConnection) => void): InMemoryTransport {
  let spawnCount = 0
  let live: {
    closed: boolean
    inFlight: Set<AbortController>
    faultListeners: Set<(fault: WorkerFault) => void>
  } | null = null

  return {
    get spawnCount() {
      return spawnCount
    },

    crash(fault: WorkerFault = { name: 'Error', message: 'worker-sdk: simulated worker crash' }) {
      const current = live
      if (!current || current.closed)
        return
      current.closed = true
      for (const controller of current.inFlight)
        controller.abort(new DOMException('worker-sdk: worker crashed', 'AbortError'))
      current.inFlight.clear()
      for (const listener of current.faultListeners)
        listener(fault)
    },

    connect(): ClientConnection {
      spawnCount += 1

      const unary = new Map<string, (request: unknown, context: { signal: AbortSignal }) => unknown>()
      const streaming = new Map<string, (request: unknown, context: { signal: AbortSignal }) => AsyncIterable<unknown>>()
      const inFlight = new Set<AbortController>()
      const faultListeners = new Set<(fault: WorkerFault) => void>()
      const current = { closed: false, inFlight, faultListeners }
      live = current

      const serveConnection: ServeConnection = {
        handle(eventId, handler) {
          unary.set(eventId, handler)
          return () => {
            if (unary.get(eventId) === handler)
              unary.delete(eventId)
          }
        },
        handleStream(eventId, handler) {
          streaming.set(eventId, handler)
          return () => {
            if (streaming.get(eventId) === handler)
              streaming.delete(eventId)
          }
        },
        close() {
          current.closed = true
          unary.clear()
          streaming.clear()
        },
      }

      // The worker boots here: register everything before the first call.
      serve(serveConnection)

      function begin(options: CallOptions | undefined): { controller: AbortController, signal: AbortSignal } {
        const controller = new AbortController()
        if (current.closed)
          controller.abort(CLOSED)
        else
          inFlight.add(controller)
        return {
          controller,
          signal: linkSignals(options?.signal, controller.signal),
        }
      }

      return {
        async invoke(eventId, request, callOptions) {
          const { controller, signal } = begin(callOptions)
          const gate = abortGate(signal)
          try {
            // Cross-thread hop: nothing may resolve in the same turn.
            await Promise.resolve()
            if (signal.aborted) {
              throw signal.reason instanceof Error
                ? signal.reason
                : CLOSED
            }
            const handler = unary.get(eventId)
            if (!handler)
              throw new Error(`worker-sdk: in-memory worker has no handler for "${eventId}"`)
            return await Promise.race([
              Promise.resolve(handler(request, { signal })),
              gate.promise,
            ])
          }
          finally {
            gate.dispose()
            inFlight.delete(controller)
          }
        },

        stream(eventId, request, callOptions) {
          return (async function* iterate() {
            const { controller, signal } = begin(callOptions)
            const gate = abortGate(signal)
            let finished = false
            try {
              await Promise.resolve()
              if (signal.aborted) {
                throw signal.reason instanceof Error
                  ? signal.reason
                  : CLOSED
              }
              const handler = streaming.get(eventId)
              if (!handler)
                throw new Error(`worker-sdk: in-memory worker has no stream handler for "${eventId}"`)

              const iterator = handler(request, { signal })[Symbol.asyncIterator]()
              try {
                while (true) {
                  const step = await Promise.race([
                    iterator.next(),
                    gate.promise,
                  ])
                  if (step.done) {
                    finished = true
                    return
                  }
                  yield step.value
                }
              }
              finally {
                if (!finished) {
                  // The consumer stopped early: tell the handler, and let it run
                  // its own cleanup, exactly as a cancelled Eventa stream does.
                  controller.abort(CANCELLED)
                  try {
                    await iterator.return?.()
                  }
                  catch {
                    // Cleanup throwing cannot change a cancellation.
                  }
                }
              }
            }
            finally {
              gate.dispose()
              inFlight.delete(controller)
            }
          })()
        },

        onFault(listener) {
          faultListeners.add(listener)
          return () => {
            faultListeners.delete(listener)
          }
        },

        close() {
          current.closed = true
          for (const controller of inFlight)
            controller.abort(CLOSED)
          inFlight.clear()
          faultListeners.clear()
          unary.clear()
          streaming.clear()
        },
      }
    },
  }
}
