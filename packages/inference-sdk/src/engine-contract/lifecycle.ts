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

/** The two members every engine has, regardless of kind. */
interface EngineLifecycle {
  /** Release the worker and its GPU allocation. Idempotent. */
  terminate: () => void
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
 */
export type GenerateEvent<TOut>
  = | { type: 'progress', progress: ProgressPayload }
    | { type: 'delta', text: string }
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
 * Drain a generator to its terminal artifact, discarding deltas and progress.
 *
 * The failure is synthesized rather than thrown because a stream that ends
 * without a `result` is a contract violation, not an exception to catch.
 */
export async function drainGenerate<TOut>(
  events: AsyncIterable<GenerateEvent<TOut>>,
): Promise<ContractResult<TOut>> {
  for await (const event of events) {
    if (event.type === 'result')
      return { ok: true, value: event.value }
  }
  return {
    ok: false,
    error: { code: 'INFERENCE_FAILED', message: 'generate stream ended without a result', recoverable: false },
  }
}
