/**
 * The transport seam.
 *
 * Everything above this file — contracts, the serve shell, the client, the prime
 * handshake, restart policy — is written against these two interfaces and knows
 * nothing about Web Workers, `postMessage`, or Eventa. That is the whole point:
 * the lifecycle is the reusable part, and the wire is the replaceable part.
 *
 * Two implementations ship:
 * - `./eventa-main` + `./eventa-worker` — Eventa invoke/stream over a real
 *   `Worker` (a Web Worker in the browser, and anything else exposing the same
 *   four methods).
 * - `./in-memory` — direct calls in one thread, used by the suites and by any
 *   worker that wants the same lifecycle without a thread.
 *
 * A third is expected: the semantic-search worker's hand-rolled `{ id, type }`
 * protocol can implement these four methods and adopt the lifecycle without
 * rewriting its wire format.
 */

import type { WorkerFault } from '../faults'

/** Per-call options every transport accepts. */
export interface CallOptions {
  /** Cancels the call. The transport must abort the work on the worker side. */
  readonly signal?: AbortSignal
}

/**
 * The main-thread half of one worker connection.
 *
 * One connection per spawned worker: after a crash the client asks the
 * transport for a new one, so a connection never has to survive its worker.
 */
export interface ClientConnection {
  /** Send one request, settle with one response. */
  invoke: (eventId: string, request: unknown, options?: CallOptions) => Promise<unknown>
  /** Send one request, iterate the responses. Stops when the iterator stops. */
  stream: (eventId: string, request: unknown, options?: CallOptions) => AsyncIterable<unknown>
  /**
   * Observe the worker dying — a fatal error, a broken pipe, a terminated
   * thread. Listeners are called at most once.
   */
  onFault: (listener: (fault: WorkerFault) => void) => () => void
  /** Release the worker. In-flight calls must reject. */
  close: () => void
}

/** How the main thread spawns and reaches workers. */
export interface ClientTransport {
  /** Spawn a worker and open a connection to it. */
  connect: () => ClientConnection
}

/** What a handler may use while serving one request. */
export interface HandlerContext {
  /** Aborted when the caller cancels or the connection dies. */
  readonly signal: AbortSignal
}

export type UnaryHandler = (request: unknown, context: HandlerContext) => unknown | Promise<unknown>

export type StreamHandler = (request: unknown, context: HandlerContext) => AsyncIterable<unknown>

/**
 * The worker-side half: the ability to answer event ids.
 *
 * A serve connection is not the mirror of a client connection — the worker is
 * called, it does not call — so the two interfaces are deliberately different
 * shapes rather than one duplex object.
 */
export interface ServeConnection {
  /** Answer `eventId` with one value. Returns an unregister function. */
  handle: (eventId: string, handler: UnaryHandler) => () => void
  /** Answer `eventId` with a sequence. Returns an unregister function. */
  handleStream: (eventId: string, handler: StreamHandler) => () => void
  /** Stop serving. Registered handlers become unreachable. */
  close: () => void
}
