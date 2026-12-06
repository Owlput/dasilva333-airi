/**
 * What an engine must implement, one interface per kind.
 *
 * The four interfaces below are the whole surface an engine exposes. They are
 * not four flavours of one method: each kind makes a different promise, so each
 * returns the shape its promise needs — a converter settles into one artifact,
 * a generator streams content that did not exist, a decider answers once from a
 * bounded set, a measurer reports readings with no terminal answer.
 *
 * The host owns everything else (`GpuWorkerHost` for lifecycle and resilience,
 * `runtime.ts` for worker URLs and status). An engine implements this and
 * nothing about how it is spawned.
 */

import type { ErrorPayload, ProgressPayload } from '../protocol'
import type { ConvertManifest, DecideManifest, GenerateManifest, MeasureManifest } from './manifest'

import { errorMessageFrom } from '@moeru/std'

import { classifyError, InferenceAbortError, InferenceTimeoutError, isRecoverable } from '../protocol'

/**
 * Either a value or a coded failure.
 *
 * Engine calls do not throw across the boundary: a caller that must branch on
 * the failure — OOM means "offer a smaller model", device lost means "reload on
 * wasm", cancelled means "silence" — should not need a try/catch per engine.
 * The vocabulary is the wire's (`ErrorPayload`), so a worker error and a client
 * refusal speak the same codes.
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
 * and this carries the code and recoverability through the throw so the caller
 * still sees what the engine reported.
 */
export class InferenceContractError extends Error {
  override readonly name = 'InferenceContractError'
  readonly code: ContractFailure['code']
  readonly recoverable: boolean

  constructor(failure: ContractFailure) {
    super(failure.message)
    this.code = failure.code
    this.recoverable = failure.recoverable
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
  if (error.code === 'CANCELLED')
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
  // A failure that already crossed a contract boundary keeps its own code.
  // Re-classifying it by message would turn a forwarded `OOM` into a generic
  // inference failure — relevant to proxies, which rethrow what a leader reported.
  if (error instanceof InferenceContractError) {
    return { code: error.code, message: error.message, recoverable: error.recoverable }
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
    code,
    message: errorMessageFrom(error) ?? String(error),
    recoverable: isRecoverable(code),
  }
}

/** Shared options on every engine call. */
export interface EngineInvokeOptions {
  /**
   * Cancels the call. A cancelled call resolves `{ ok: false }` with `CANCELLED`
   * (`convert`, `decide`) or ends the stream (`generate`, `measure`); it does not
   * throw, and the engine must release the GPU slot before settling.
   */
  signal?: AbortSignal
  /** Download / compile / warmup / inference progress, normalized to 0-100. */
  onProgress?: (progress: ProgressPayload) => void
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

/** The two members every engine has, regardless of kind. */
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
   * builds its ONNX session inside `generate` and takes no model id.
   */
  activate?: (options?: EngineActivationOptions) => Promise<ContractResult<EngineActivationReport>>
  /** Release weights without destroying the client; absent when `residency` is `perCall`. */
  unload?: () => Promise<ContractResult<void>>
}

/**
 * Convert with fidelity: the same information in another representation.
 *
 * The answer is one artifact even when the worker streams pieces to build it —
 * kokoro accumulates audio segments into a buffer, whisper joins transcript
 * segments. Partial artifacts are not part of the contract; progress is
 * reported through {@link EngineInvokeOptions.onProgress}.
 */
export interface ConvertEngine<TIn = unknown, TOut = unknown> extends EngineLifecycle {
  readonly manifest: ConvertManifest
  convert: (input: TIn, options?: EngineInvokeOptions) => Promise<ContractResult<TOut>>
}

/**
 * One event from a generator.
 *
 * `delta` carries incremental text where the engine produces it; engines that
 * produce animation or images report `progress` per step instead and send the
 * artifact once in `result`.
 *
 * `error` exists because a stream has no return value to carry a failure: an
 * engine that fails after its first delta must say so inside the stream, or the
 * caller cannot tell it from a stream that simply ended. It is terminal — no
 * `result` follows it — and {@link drainGenerate} turns it back into the
 * `ContractResult` shape non-streaming callers expect.
 */
export type GenerateEvent<TOut>
  = | { type: 'progress', progress: ProgressPayload }
    | { type: 'delta', text: string }
    | { type: 'error', error: ContractFailure }
    | { type: 'result', value: TOut }

/**
 * Generate with creativity: content that was not in the input.
 *
 * Results arrive as a stream because that is what generation is — tokens, steps,
 * frames. A caller that only wants the artifact drains it with
 * {@link drainGenerate}.
 */
export interface GenerateEngine<TIn = unknown, TOut = unknown> extends EngineLifecycle {
  readonly manifest: GenerateManifest
  generate: (input: TIn, options?: EngineInvokeOptions) => AsyncIterable<GenerateEvent<TOut>>
}

/**
 * Decide: one outcome from a bounded, documented set.
 *
 * The answer is a member of a set the engine documents (a probe's
 * `choice`/`score`/`noul`, an act decision), never free-form content — if the
 * answer can be arbitrary text, the engine is a generator.
 */
export interface DecideEngine<TIn = unknown, TOut = unknown> extends EngineLifecycle {
  readonly manifest: DecideManifest
  decide: (input: TIn, options?: EngineInvokeOptions) => Promise<ContractResult<TOut>>
}

/** One reading of a measured signal. */
export interface MeasureEvent<TOut> {
  type: 'reading'
  /** Host clock, milliseconds. */
  at: number
  value: TOut
}

/**
 * Measure: a reading of the input over time, with no terminal answer.
 *
 * Readings are latest-wins — a consumer that falls behind may drop older ones,
 * which is why the SDK never buffers this stream. Where a reading is a
 * decision* (speech / not speech) rather than a number, the engine is a
 * {@link DecideEngine} applied per frame.
 */
export interface MeasureEngine<TIn = unknown, TOut = unknown> extends EngineLifecycle {
  readonly manifest: MeasureManifest
  measure: (input: TIn, options?: EngineInvokeOptions) => AsyncIterable<MeasureEvent<TOut>>
}

/**
 * Every engine, discriminated by `manifest.kind`.
 *
 * NOTICE: the payload types are erased to `any` here. Concrete engines are
 * parameterized (`ConvertEngine<string, ArrayBuffer>`), and a union of
 * parameterized interfaces is not assignable from its members under
 * `strictFunctionTypes` — the call payload sits in a contravariant position. A
 * registry only narrows by kind and then delegates to the concrete engine, so
 * nothing ever reads the payload through this union.
 */
export type EngineRuntime
  = | ConvertEngine<any, any>
    | GenerateEngine<any, any>
    | DecideEngine<any, any>
    | MeasureEngine<any, any>

export function isConvertEngine(engine: EngineRuntime): engine is ConvertEngine {
  return engine.manifest.kind === 'convert'
}

export function isGenerateEngine(engine: EngineRuntime): engine is GenerateEngine {
  return engine.manifest.kind === 'generate'
}

export function isDecideEngine(engine: EngineRuntime): engine is DecideEngine {
  return engine.manifest.kind === 'decide'
}

export function isMeasureEngine(engine: EngineRuntime): engine is MeasureEngine {
  return engine.manifest.kind === 'measure'
}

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

/**
 * Drain a generator to its terminal artifact, discarding deltas and progress.
 *
 * The failure is synthesized rather than thrown because a stream that ends
 * without a `result` is a contract violation, not an exception to catch — and a
 * stream that reports one carries a real failure the caller must see.
 */
export async function drainGenerate<TOut>(
  events: AsyncIterable<GenerateEvent<TOut>>,
): Promise<ContractResult<TOut>> {
  for await (const event of events) {
    if (event.type === 'result')
      return { ok: true, value: event.value }
    if (event.type === 'error')
      return { ok: false, error: event.error }
  }
  return {
    ok: false,
    error: { code: 'INFERENCE_FAILED', message: 'generate stream ended without a result', recoverable: false },
  }
}
