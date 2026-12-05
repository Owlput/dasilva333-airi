/**
 * `@proj-airi/worker-sdk` — worker lifecycle, transport-agnostic.
 *
 * A worker is declared once as a {@link defineWorkerContract contract}, served by
 * a {@link serveWorker shell} inside the thread or scope that runs the work, and
 * reached through a {@link createWorkerClient client} that handles spawning,
 * priming, readiness, cancellation, faults and restart.
 *
 * Transports are plugged in, not assumed:
 * - `@proj-airi/worker-sdk/transport/eventa-main` + `/transport/eventa-worker`
 *   for a real Web Worker speaking Eventa invoke/stream.
 * - `@proj-airi/worker-sdk/transport/in-memory` for the same lifecycle without a
 *   thread.
 *
 * The design and its migration plan are in
 * [`docs/design-worker-management.md`](../../docs/design-worker-management.md).
 */

export type {
  RestartPolicy,
  WorkerClient,
  WorkerClientOptions,
  WorkerState,
} from './client'
export { createWorkerClient } from './client'
export type {
  AnyOp,
  ClientOps,
  IsStreamOp,
  OpCallOptions,
  OpContext,
  OpNames,
  OpShape,
  OpTable,
  PrimeEnv,
  PrimeRequest,
  PrimeResult,
  RequestOf,
  ResponseOf,
  RuntimeOps,
  StreamOp,
  UnaryOp,
  WorkerContract,
} from './contract'
export {
  defineWorkerContract,
  isStreamOp,
  opEventId,
  opNames,
  PRIME_EVENT_ID,
  streamOp,
  unaryOp,
} from './contract'

export {
  isAbortLike,
  isWorkerFault,
  toWorkerFault,
  toWorkerFaultError,
  WorkerFaultError,
} from './faults'
export type { ServedWorker, WorkerRuntime } from './serve'
export { serveWorker } from './serve'
export type {
  CallOptions,
  ClientConnection,
  ClientTransport,
  HandlerContext,
  ServeConnection,
  StreamHandler,
  UnaryHandler,
} from './transport/types'
