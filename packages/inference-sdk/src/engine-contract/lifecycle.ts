/**
 * What every engine shares, apart from the call itself.
 *
 * A concrete engine answers `invoke` (`./stream`); this file is the rest of the
 * contract: how a failure is carried instead of thrown, which options a call
 * accepts, and the two lifecycle members that load and release weights. The kind
 * an engine declares (`manifest.kind`) survives as data — the directory queries
 * by it — but it no longer picks a second method for a consumer to learn.
 *
 * The host owns everything else (`GpuWorkerHost` for lifecycle and resilience,
 * `runtime.ts` for worker URLs and status). An engine implements this and
 * nothing about how it is spawned.
 */

import type { ErrorBehavior, ErrorPayload, ProgressPayload } from '../protocol'

import { errorMessageFrom } from '@moeru/std'

import { behaviorOf, classifyError, InferenceAbortError, InferenceTimeoutError } from '../protocol'

/**
 * Either a value or a coded failure.
 *
 * Engine calls do not throw across the boundary: a caller that must branch on
 * the failure — OOM means "offer a smaller model", device lost means "reload on
 * wasm", cancelled means "silence" — should not need a try/catch per engine.
 * The vocabulary is the wire's (`ErrorPayload`), so a worker error and a client
 * refusal speak the same codes.
 *
 * What a caller branches on is `behavior` (`retry` | `fallback` | `stop` |
 * `cancel`); `code` names the cause as free-form data, so a remote engine can
 * report `AUTH` or `HTTP_429` without the SDK growing an enum for it.
 *
 * NOTICE: an `invoke` does not answer this shape — it returns the stream of
 * `./stream`, whose failures are rejections carrying {@link InferenceContractError}.
 * This type stays because activation, unloading and the engines' own internals
 * still answer it, and because `toContractFailure` is how either side names a
 * failure with a code.
 */
export type ContractFailure = ErrorPayload

/** A value or one of the failure codes the wire already defines. */
export type ContractResult<T>
  = | { ok: true, value: T }
    | { ok: false, error: ContractFailure }

/**
 * A contract failure, thrown at a boundary whose own API cannot return a result.
 *
 * Most boundaries in AIRI can: a provider `fetch` returns a `Response`, a preload
 * task resolves or rejects. Neither can return `ContractResult`, so they throw —
 * and this carries the behaviour and the cause through the throw so the caller
 * still sees what the engine reported. It is also what `settle` (`./consume`) and
 * the adapters reject with, which is why the vocabulary survives a stream boundary.
 */
export class InferenceContractError extends Error {
  override readonly name = 'InferenceContractError'
  readonly code: string
  readonly behavior: ErrorBehavior
  /** Cause-specific facts, carried across the throw so a caller still sees them. */
  readonly details?: Readonly<Record<string, unknown>>

  constructor(failure: ContractFailure) {
    super(failure.message)
    this.code = failure.code
    this.behavior = failure.behavior
    this.details = failure.details
  }
}

/**
 * Unwrap a result, throwing the failure for callers that cannot return one.
 *
 * `CANCELLED` and `TIMEOUT` are re-thrown as the SDK's canonical errors rather
 * than as a generic contract error: downstream code recognizes cancellation by
 * `name === 'AbortError'` (silence the caption) and a wedge by
 * `name === 'TimeoutError'` (restart the worker), and unwrapping must not erase
 * that distinction on the way out.
 */
export function unwrapContractResult<T>(result: ContractResult<T>): T {
  if (result.ok)
    return result.value

  const { error } = result
  if (error.behavior === 'cancel')
    throw new InferenceAbortError(error.message)
  if (error.code === 'TIMEOUT')
    throw new InferenceTimeoutError(error.message)
  throw new InferenceContractError(error)
}

/**
 * Translate a thrown error into the failure shape the contract returns.
 *
 * An engine still throws internally — the Eventa stream rejects, the host rejects
 * on device loss, `throwIfAborted` throws — so every implementation needs this
 * same translation at its boundary. `phase` only chooses the fallback code when
 * the error carries none of its own (`OOM`, `DEVICE_LOST` and `TIMEOUT` win over
 * the phase hint), so a load failure does not report itself as an inference one.
 */
export function toContractFailure(
  error: unknown,
  phase: 'load' | 'inference' = 'inference',
): ContractFailure {
  // A failure that already crossed a contract boundary keeps its own vocabulary.
  // Re-classifying it by message would turn a forwarded `OOM` into a generic
  // inference failure — relevant to proxies, which rethrow what a leader reported.
  if (error instanceof InferenceContractError) {
    return {
      behavior: error.behavior,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    }
  }

  // Cancellation is recognized by name, not only by class: `AbortSignal.reason`
  // is a DOMException named 'AbortError' whenever a signal is aborted without a
  // reason, and `throwIfAborted` rethrows that reason verbatim.
  const cancelled = error instanceof InferenceAbortError || (error as Error)?.name === 'AbortError'
  const code = cancelled
    ? 'CANCELLED'
    : error instanceof InferenceTimeoutError
      ? 'TIMEOUT'
      : classifyError(error, phase)
  return {
    behavior: behaviorOf(code),
    code,
    message: errorMessageFrom(error) ?? String(error),
  }
}

/** Shared options on every engine call. */
export interface EngineInvokeOptions {
  /**
   * Cancels the call. An aborted `invoke` ends its stream — or rejects, when the
   * engine had not yielded yet — and it does not throw a failure the caller must
   * classify: the stream's own rejection says `CANCELLED`. The engine releases its
   * GPU slot before settling either way.
   */
  signal?: AbortSignal
  /** Download / compile / warmup / inference progress, normalized to 0-100. */
  onProgress?: (progress: ProgressPayload) => void
  /**
   * The conversation this call belongs to, when the engine can keep one.
   *
   * Opaque to the SDK: the caller chooses the key, and the engine keys whatever
   * continuity it has by it — a provider's server-side conversation, a recognition
   * stream's buffer. Two calls with the same key are one session to the engine;
   * absent is one call with no continuity, which is what a stateless engine sees.
   * An engine that answers for a session echoes the key on its items
   * (`Progress.session`), so a caller running several over one engine can tell
   * them apart.
   *
   * It is a call option and not a field of the payload because the payload is the
   * caller's artifact, carried verbatim: to add a field the contract would have to
   * copy it, and a copy loses whatever a class keeps in internal slots (`ImageData`
   * is the one in this repo).
   */
  session?: string
}

/**
 * What the host passes when it asks an engine to become ready.
 *
 * `model` is an `EngineModelDescriptor.id` from the engine's own catalog, so the
 * caller selects from what the engine published and never has to know a
 * quantization or a device string.
 */
export interface EngineActivationOptions {
  /** `EngineModelDescriptor.id`; absent asks for the engine's default model. */
  model?: string
  /** Cancels the load. A cancelled load resolves `{ ok: false }` with `CANCELLED`. */
  signal?: AbortSignal
  /** Download / compile / warmup progress, normalized to 0-100. */
  onProgress?: (progress: ProgressPayload) => void
}

/**
 * What activation settled on.
 *
 * `model` reports what is actually resident, which the engine may have changed
 * while loading (device fallback, WASM promotion, a quantized replacement). The
 * host keeps its own selection honest with it rather than assuming the request
 * was honoured verbatim.
 */
export interface EngineActivationReport {
  model?: string
  /** Engine-native facts about the load (device, dtype, voices). Opaque to the host. */
  details?: Readonly<Record<string, unknown>>
}

/** The two members every engine has, regardless of what it does. */
export interface EngineLifecycle {
  /** Release the worker and its GPU allocation. Idempotent. */
  terminate: () => void
  /**
   * Load weights and become ready to serve `options.model`.
   *
   * Present on every engine that holds weights between calls — that is, every
   * `residency` but `perCall`, where the invoke builds and discards. Repeated
   * calls for the same model are a no-op; asking for another model replaces it.
   *
   * NOTICE: absent is legal for `perCall` engines (the invoke builds and
   * discards), for `alwaysOn` ones (started by their consumer), and for engines
   * whose first invoke *is* the activation and has nothing to select — FlowMDM
   * builds its ONNX session inside `invoke` and takes no model id.
   *
   * A remote engine is one of those `perCall` cases, and that is deliberate: there
   * is no handshake answering "can this be used right now". Its first call is the
   * answer, and what it reports is the failure's behaviour — `stop` for a rejected
   * credential, `retry` for a service that is busy — with the specific cause in
   * `code`. A caller that wants to know before sending work sends one cheap call,
   * not a second protocol for readiness.
   */
  activate?: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Release weights without destroying the client; absent when `residency` is `perCall`. */
  unload?: () => Promise<ContractResult<void>>
}

/**
 * One event from a generator-shaped engine's own producer.
 *
 * This is not a consumer's surface: `fromText` and `fromGenerate` (`./stream`)
 * turn it into the one `EngineStream` every caller reads. It exists because
 * generation is rarely pull-driven — a worker posts a token, a channel delivers a
 * message, a pipeline stage logs its progress — so an engine's producer pushes,
 * and this is the vocabulary it pushes with:
 *
 * - `progress` carries no text and is not an artifact, so the adapters forward it
 *   to the caller's `onProgress` instead of yielding it;
 * - `delta` is one incremental piece, which `fromText` yields as an item;
 * - `result` closes the stream with the artifact, `done: true`;
 * - `error` exists because a stream has no return value to carry a failure: the
 *   adapters reject with it, so a caller sees the same `InferenceContractError` it
 *   would see from any other engine.
 */
export type GenerateEvent<TOut>
  = | { type: 'progress', progress: ProgressPayload }
    | { type: 'delta', text: string }
    | { type: 'error', error: ContractFailure }
    | { type: 'result', value: TOut }

/**
 * Bridge a push-style producer into the event stream a generator promises.
 *
 * Generation is rarely pull-driven: the worker posts a token, a channel delivers
 * a message, a pipeline stage logs its progress. Those producers push while a
 * promise runs, so an engine has to queue the pushes and wake the consumer —
 * this is that queue, once, instead of in every engine. `run` emits its own
 * `delta`/`progress` and resolves with the terminal artifact; a throw becomes
 * the terminal `error` event rather than escaping the stream.
 *
 * NOTICE: the producer keeps running if the consumer abandons the iteration
 * (`for await` + `break`). Hand the work a `signal` when it must stop.
 */
export function streamFromProducer<TOut>(
  run: (emit: (event: GenerateEvent<TOut>) => void) => Promise<TOut>,
): AsyncIterable<GenerateEvent<TOut>> {
  const queue: GenerateEvent<TOut>[] = []
  let notify: (() => void) | null = null
  let finished = false
  let failure: unknown = null

  // Waking through a local keeps the closure's narrowing out of it: `notify` is
  // assigned both here and in the generator body below.
  const wake = () => {
    const resume = notify
    notify = null
    resume?.()
  }

  const push = (event: GenerateEvent<TOut>) => {
    queue.push(event)
    wake()
  }

  const task = (async () => {
    try {
      push({ type: 'result', value: await run(push) })
    }
    catch (error) {
      failure = error
    }
    finally {
      finished = true
      wake()
    }
  })()

  async function* events(): AsyncIterable<GenerateEvent<TOut>> {
    while (true) {
      while (queue.length > 0)
        yield queue.shift()!
      if (finished)
        break
      await new Promise<void>((resolve) => {
        notify = resolve
      })
    }
    await task
    if (failure)
      yield { type: 'error', error: toContractFailure(failure) }
  }

  return events()
}
