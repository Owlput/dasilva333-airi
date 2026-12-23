/**
 * The worker contract: one declaration per worker, from which the serve shell
 * and the client both derive their bindings.
 *
 * A contract is a `kind` plus a table of operation shapes. It produces **ids and
 * types**, never sockets — how the bytes move is the transport's business
 * (`./transport/types.ts`). That split is what lets the same lifecycle layer sit
 * on Eventa in a Web Worker, on direct calls in one thread, or on a legacy
 * `postMessage` protocol without any of them learning about each other.
 *
 * Declaring an operation once is the point: the shell's handler table and the
 * client's method table are both projected from this object, so they cannot
 * disagree, and adding an operation is one edit rather than three.
 *
 * @example
 * ```ts
 * export const searchContract = defineWorkerContract({
 *   kind: 'search',
 *   ops: {
 *     index: unaryOp<DocumentBatch, number>(),
 *     query: unaryOp<Query, SearchResult[]>(),
 *     snapshot: unaryOp<void, Snapshot>(),
 *   },
 * })
 * ```
 */

/**
 * Type-only carrier for an operation's request/response pair.
 *
 * Never present at runtime — the fields are optional and no factory here
 * populates them. They exist so `RequestOf` / `ResponseOf` can read the pair
 * back out of a declared table.
 */
export interface OpShape<Request, Response> {
  readonly __request?: Request
  readonly __response?: Response
}

/** An operation that answers exactly once. */
export interface UnaryOp<Request = void, Response = void> extends OpShape<Request, Response> {
  readonly stream?: false
}

/** An operation that answers with a sequence. */
export interface StreamOp<Request = void, Response = void> extends OpShape<Request, Response> {
  readonly stream: true
}

export type AnyOp = UnaryOp<unknown, unknown> | StreamOp<unknown, unknown>
export type OpTable = Record<string, AnyOp>

/**
 * Declare a unary operation.
 *
 * Use when:
 * - The worker answers with exactly one value (a count, a transcript, a result).
 *
 * Returns:
 * - An {@link UnaryOp} carrying `Request`/`Response` at the type level only.
 */
export function unaryOp<Request = void, Response = void>(): UnaryOp<Request, Response> {
  return {}
}

/**
 * Declare a streaming operation.
 *
 * Use when:
 * - The worker answers with a sequence (progress, audio segments, tokens).
 *
 * Returns:
 * - A {@link StreamOp} carrying `Request`/`Response` at the type level only.
 */
export function streamOp<Request = void, Response = void>(): StreamOp<Request, Response> {
  return { stream: true }
}

export interface WorkerContract<Kind extends string = string, Ops extends OpTable = OpTable> {
  /** Worker identity. Must be unique per worker type; it prefixes every event id. */
  readonly kind: Kind
  /** The operations this worker serves. */
  readonly ops: Ops
}

/** Kinds a contract may not claim, because the lifecycle protocol owns them. */
const RESERVED_KINDS = new Set(['worker'])

const IDENTIFIER = /^[a-z0-9][a-z0-9-]*$/i

/**
 * Declare a worker contract.
 *
 * Use when:
 * - Defining the operations of a new worker, once, in a module both the worker
 *   entry and the main thread can import.
 *
 * Expects:
 * - `kind` and every op name to be alphanumeric-with-hyphens, so the derived
 *   event ids stay unambiguous; `kind` must not be `worker` (reserved for the
 *   prime protocol).
 *
 * Returns:
 * - The same object, typed. Validation runs immediately: a malformed contract
 *   is a programming error and should fail at module evaluation, not on the
 *   first request.
 */
export function defineWorkerContract<const C extends WorkerContract>(contract: C): C {
  if (!IDENTIFIER.test(contract.kind))
    throw new TypeError(`worker-sdk: contract kind "${contract.kind}" must match ${IDENTIFIER}`)
  if (RESERVED_KINDS.has(contract.kind))
    throw new TypeError(`worker-sdk: contract kind "${contract.kind}" is reserved by the lifecycle protocol`)

  for (const [name, op] of Object.entries(contract.ops)) {
    if (!IDENTIFIER.test(name))
      throw new TypeError(`worker-sdk: op "${name}" of "${contract.kind}" must match ${IDENTIFIER}`)
    if (op == null || typeof op !== 'object')
      throw new TypeError(`worker-sdk: op "${contract.kind}:${name}" must be a unaryOp() or streamOp()`)
  }

  return contract
}

/** Event id of one operation. Both sides derive it here, so they cannot drift. */
export function opEventId(kind: string, op: string): string {
  return `${kind}:${op}`
}

/**
 * Event id of the prime handshake. Namespaced under `worker:` rather than the
 * contract kind so it is identical for every worker and cannot collide with an
 * operation.
 */
export const PRIME_EVENT_ID = 'worker:prime'

/**
 * What the client hands the worker at prime time.
 *
 * `config` is deliberately `unknown`: the lifecycle layer has no opinion about
 * what a worker needs, and a cast at the consumer's own boundary is cheaper than
 * a generic parameter threaded through every signature here.
 */
export interface PrimeRequest {
  readonly kind: string
  readonly config?: unknown
}

/** What a runtime's `prime` hook receives. */
export interface PrimeEnv {
  /** Whatever the client passed as `primeConfig`. Opaque to this layer. */
  readonly config: unknown
}

/** What the worker reports back once primed. */
export interface PrimeResult {
  readonly kind: string
  /** Operation names this worker can actually serve, sorted. */
  readonly ops: readonly string[]
}

export type OpNames<C extends WorkerContract> = keyof C['ops'] & string

export type RequestOf<C extends WorkerContract, N extends OpNames<C>>
  = C['ops'][N] extends OpShape<infer Request, unknown> ? Request : never

export type ResponseOf<C extends WorkerContract, N extends OpNames<C>>
  = C['ops'][N] extends OpShape<unknown, infer Response> ? Response : never

export type IsStreamOp<C extends WorkerContract, N extends OpNames<C>>
  = C['ops'][N] extends StreamOp<unknown, unknown> ? true : false

/** What the worker shell hands each handler. */
export interface OpContext {
  /**
   * Aborted when the caller cancels the request or the connection dies. Handlers
   * that hold a device or a lock must watch this.
   */
  readonly signal: AbortSignal
}

/** Per-call options a consumer may pass to any client operation. */
export interface OpCallOptions {
  readonly signal?: AbortSignal
}

/** The handler table a worker must supply, one entry per declared operation. */
export type RuntimeOps<C extends WorkerContract> = {
  [N in OpNames<C>]: IsStreamOp<C, N> extends true
    ? (request: RequestOf<C, N>, context: OpContext) => AsyncIterable<ResponseOf<C, N>>
    : (request: RequestOf<C, N>, context: OpContext) => ResponseOf<C, N> | Promise<ResponseOf<C, N>>
}

/**
 * The method table a consumer gets back from `createWorkerClient`.
 *
 * Every operation takes `(request, options?)`. Operations that take no request
 * declare `RequestOf` as `void`, and TypeScript lets such a parameter be
 * omitted — so `snapshot()` reads naturally without the ambiguity of an
 * overload that has to guess, at runtime, whether the first argument was a
 * request or the options.
 */
export type ClientOps<C extends WorkerContract> = {
  [N in OpNames<C>]: IsStreamOp<C, N> extends true
    ? (request: RequestOf<C, N>, options?: OpCallOptions) => AsyncIterable<ResponseOf<C, N>>
    : (request: RequestOf<C, N>, options?: OpCallOptions) => Promise<ResponseOf<C, N>>
}

/**
 * Whether an operation streams. Rules the whole split: the shell picks the
 * handler kind from it, the client picks the call kind from it.
 */
export function isStreamOp(op: AnyOp | undefined): boolean {
  return op != null && typeof op === 'object' && op.stream === true
}

/** Operation names of a contract, sorted for a stable capability report. */
export function opNames(contract: WorkerContract): string[] {
  return Object.keys(contract.ops).sort()
}
