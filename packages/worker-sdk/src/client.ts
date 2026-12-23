/**
 * The client: one typed method per operation, plus the lifecycle nobody else
 * provides.
 *
 * What it owns:
 * - **Spawn and prime.** The worker is started on first use, primed once, and
 *   the capability list it reports gates every call. A request issued before the
 *   handshake finishes simply waits on it; a request for an operation the worker
 *   does not advertise fails immediately instead of hanging.
 * - **Liveness.** A worker that dies during module evaluation sends nothing.
 *   The transport's fault signal turns that into a rejection with a fault in it,
 *   not a promise that never settles.
 * - **Restart.** Bounded, consecutive, opt-in. A respawn re-primes and refills
 *   the capability gate; a request that was in flight when the worker died is
 *   rejected rather than silently replayed, because replaying a generation with
 *   side effects is worse than failing it.
 * - **One error type.** Everything a caller can catch is a {@link WorkerFaultError}
 *   carrying the engine's own `name`, so classification keeps working.
 */

import type {
  ClientOps,
  OpCallOptions,
  PrimeResult,
  WorkerContract,
} from './contract'
import type { ClientConnection, ClientTransport } from './transport/types'

import { opEventId, opNames, PRIME_EVENT_ID } from './contract'
import { toAbortError, toWorkerFaultError, WorkerFaultError } from './faults'

export interface RestartPolicy {
  /**
   * How many *consecutive* respawns are allowed before the worker is declared
   * unrecoverable. Resets on every successful prime. Default `0` — no restart,
   * which is the right default for a caller that has its own supervisor.
   */
  attempts?: number
  /** Delay before a respawn, in milliseconds. Default 500. */
  backoffMs?: number
}

export interface WorkerClientOptions<C extends WorkerContract> {
  contract: C
  /** How to spawn and reach workers. Nothing here knows what a `Worker` is. */
  transport: ClientTransport
  /** Opt-in respawn policy for a worker that dies. */
  restart?: RestartPolicy
  /** Budget for the prime handshake. Default 10s. */
  primeTimeoutMs?: number
  /** Opaque payload handed to the runtime's `prime` hook. */
  primeConfig?: unknown
  /** Called once, when the worker is unrecoverable. */
  onFatal?: (fault: WorkerFaultError) => void
}

export type WorkerState = 'idle' | 'starting' | 'ready' | 'failed' | 'closed'

/** The client: the contract's operations plus lifecycle control. */
export type WorkerClient<C extends WorkerContract> = ClientOps<C> & {
  /** Spawn (if needed), prime (once), and resolve with the capability report. */
  ready: () => Promise<PrimeResult>
  readonly state: WorkerState
  /** The capability report from the last successful prime. */
  readonly capabilities: PrimeResult | null
  /** The fault that most recently killed the worker, if any. */
  readonly lastFault: WorkerFaultError | null
  /** Tear the worker down. Further calls reject. */
  terminate: () => void
}

const DEFAULT_PRIME_TIMEOUT_MS = 10_000
const DEFAULT_BACKOFF_MS = 500

/**
 * Create a worker client.
 *
 * Use when:
 * - A consumer needs a worker's operations with the lifecycle handled — lazy
 *   spawn, prime, readiness, cancellation, fault normalization, optional restart.
 *
 * Expects:
 * - `contract` to be the same object the worker's `serveWorker` uses (or at
 *   least the same `kind` and operation names).
 *
 * Returns:
 * - A {@link WorkerClient}. It spawns nothing until the first `ready()` or
 *   operation.
 */
export function createWorkerClient<C extends WorkerContract>(
  options: WorkerClientOptions<C>,
): WorkerClient<C> {
  const { contract, transport } = options
  const restartAttempts = Math.max(0, options.restart?.attempts ?? 0)
  const backoffMs = options.restart?.backoffMs ?? DEFAULT_BACKOFF_MS
  const primeTimeoutMs = options.primeTimeoutMs ?? DEFAULT_PRIME_TIMEOUT_MS

  let connection: ClientConnection | null = null
  let detachFault: () => void = () => {}
  let state: WorkerState = 'idle'
  let capabilities: PrimeResult | null = null
  let lastFault: WorkerFaultError | null = null
  let primePromise: Promise<PrimeResult> | null = null
  let restartsLeft = restartAttempts
  let respawnTimer: ReturnType<typeof setTimeout> | null = null
  /** A pending respawn: `promise` settles once its worker has spawned. */
  let respawn: { promise: Promise<void>, settle: () => void } | null = null
  let closed = false

  function settleRespawn(): void {
    const pending = respawn
    respawn = null
    pending?.settle()
  }

  function clearRespawn(): void {
    if (respawnTimer != null) {
      clearTimeout(respawnTimer)
      respawnTimer = null
    }
    settleRespawn()
  }

  /** Spawn one worker, cancelling any pending respawn — an eager caller brings it forward. */
  function spawn(): ClientConnection {
    clearRespawn()
    detachFault()
    const next = transport.connect()
    connection = next
    state = 'starting'
    detachFault = next.onFault((fault) => {
      handleFault(toWorkerFaultError(fault))
    })
    return next
  }

  /**
   * One place decides what a dead worker means. Called at most once per worker:
   * either the transport reported a fault, or the handshake failed on its own.
   */
  function handleFault(fault: WorkerFaultError): void {
    lastFault = fault
    primePromise = null
    capabilities = null
    state = 'failed'

    const dead = connection
    connection = null
    detachFault()
    detachFault = () => {}
    dead?.close()

    if (closed)
      return

    if (restartsLeft > 0) {
      restartsLeft -= 1
      let settle: () => void = () => {}
      const promise = new Promise<void>((resolve) => {
        settle = resolve
      })
      respawn = { promise, settle }
      respawnTimer = setTimeout(() => {
        respawnTimer = null
        if (closed) {
          settleRespawn()
          return
        }
        spawn()
        settleRespawn()
        // Re-prime eagerly so the worker is usable without a caller forcing it.
        // A second failure inside this prime goes through `handleFault` again,
        // which is what bounds a crash loop by `attempts`.
        ready().catch(() => {})
      }, backoffMs)
      return
    }

    options.onFatal?.(fault)
  }

  function failureFrom(signal: AbortSignal | undefined, error: unknown): Error {
    // A caller's own cancellation must surface as cancellation, not as a worker
    // fault — unless the worker also died, in which case the fault wins.
    if (signal?.aborted && !lastFault)
      return toAbortError(signal.reason)
    return lastFault ?? toWorkerFaultError(error)
  }

  async function doPrime(): Promise<PrimeResult> {
    const live = connection ?? spawn()
    const controller = new AbortController()
    const timer = setTimeout(() => {
      controller.abort(new DOMException('worker-sdk: prime handshake timed out', 'TimeoutError'))
    }, primeTimeoutMs)

    try {
      const request = { kind: contract.kind, config: options.primeConfig }
      const result = await live.invoke(PRIME_EVENT_ID, request, { signal: controller.signal })
      const report = asPrimeResult(result, contract.kind)

      capabilities = report
      lastFault = null
      restartsLeft = restartAttempts
      state = 'ready'
      return report
    }
    catch (error) {
      const fault = controller.signal.aborted && !lastFault
        ? toWorkerFaultError(controller.signal.reason)
        : lastFault ?? toWorkerFaultError(error)
      primePromise = null
      if (state !== 'failed')
        handleFault(fault)
      throw fault
    }
    finally {
      clearTimeout(timer)
    }
  }

  /** The current report, only when the worker is actually primed. */
  function primedReport(): PrimeResult | null {
    return state === 'ready'
      ? capabilities
      : null
  }

  async function ready(): Promise<PrimeResult> {
    if (closed)
      throw new WorkerFaultError({ name: 'AbortError', message: 'worker-sdk: client terminated' })

    const primed = primedReport()
    if (primed)
      return primed

    if (primePromise)
      return primePromise

    if (state === 'failed') {
      // A restart is in flight: a caller arriving during the backoff window
      // waits for the respawn instead of eating the fault's rejection. The
      // worker is transparently replaced, which is the whole point of the
      // policy. Without one pending, the fault is terminal.
      if (!respawn)
        throw lastFault ?? new WorkerFaultError({ name: 'Error', message: 'worker-sdk: worker is not available' })
      await respawn.promise
      const respawned = primedReport()
      if (respawned)
        return respawned
      if (primePromise)
        return primePromise
    }

    primePromise = doPrime()
    return primePromise
  }

  function assertServed(report: PrimeResult, name: string): void {
    if (!report.ops.includes(name)) {
      throw new WorkerFaultError({
        name: 'Error',
        message: `worker-sdk: worker "${contract.kind}" does not serve "${name}" (it reports: ${report.ops.join(', ') || 'nothing'})`,
      })
    }
  }

  async function callUnary(name: string, request: unknown, callOptions?: OpCallOptions): Promise<unknown> {
    const report = await ready()
    assertServed(report, name)
    const live = connection
    if (!live)
      throw lastFault ?? new WorkerFaultError({ name: 'Error', message: 'worker-sdk: worker is not available' })

    try {
      return await live.invoke(opEventId(contract.kind, name), request, { signal: callOptions?.signal })
    }
    catch (error) {
      throw failureFrom(callOptions?.signal, error)
    }
  }

  function callStream(name: string, request: unknown, callOptions?: OpCallOptions): AsyncIterable<unknown> {
    return (async function* iterate() {
      const report = await ready()
      assertServed(report, name)
      const live = connection
      if (!live)
        throw lastFault ?? new WorkerFaultError({ name: 'Error', message: 'worker-sdk: worker is not available' })

      try {
        yield* live.stream(opEventId(contract.kind, name), request, { signal: callOptions?.signal })
      }
      catch (error) {
        throw failureFrom(callOptions?.signal, error)
      }
    })()
  }

  const methods: Record<string, (request: unknown, callOptions?: OpCallOptions) => unknown> = {}
  for (const name of opNames(contract)) {
    const streaming = contract.ops[name]?.stream === true
    methods[name] = streaming
      ? (request, callOptions) => callStream(name, request, callOptions)
      : (request, callOptions) => callUnary(name, request, callOptions)
  }

  const client = {
    ...methods,
    ready,
    get state() {
      return state
    },
    get capabilities() {
      return capabilities
    },
    get lastFault() {
      return lastFault
    },
    terminate() {
      if (closed)
        return
      closed = true
      clearRespawn()
      primePromise = null
      capabilities = null
      state = 'closed'
      const live = connection
      connection = null
      detachFault()
      detachFault = () => {}
      live?.close()
    },
  }

  return client as WorkerClient<C>
}

/** Validate the handshake answer, converting a malformed one into a fault. */
function asPrimeResult(value: unknown, kind: string): PrimeResult {
  if (value == null || typeof value !== 'object')
    throw new WorkerFaultError({ name: 'Error', message: `worker-sdk: prime answered with ${typeof value}` })

  const candidate = value as { kind?: unknown, ops?: unknown }
  if (candidate.kind !== kind) {
    throw new WorkerFaultError({
      name: 'Error',
      message: `worker-sdk: expected a worker of kind "${kind}", got "${String(candidate.kind)}"`,
    })
  }
  if (!Array.isArray(candidate.ops) || candidate.ops.some(op => typeof op !== 'string')) {
    throw new WorkerFaultError({
      name: 'Error',
      message: `worker-sdk: prime answered with a malformed operation list for "${kind}"`,
    })
  }

  return { kind, ops: candidate.ops as string[] }
}
