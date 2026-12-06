/**
 * The result of an engine, as an iterator.
 *
 * Every engine answers with the same thing: a stream of values whose last item is
 * marked `done`. A unary engine is a stream of one, a generator a stream of many,
 * a progressive engine a stream whose later values supersede earlier ones, a
 * measurer a stream that never marks `done`. What differs between them is what
 * the values *are* — the modality — not how they arrive.
 *
 * Failures are the iterator's own: `next()` rejects with an
 * `InferenceContractError` (which carries a code and recoverability), and `break`
 * calls `return()`, which is cancellation. There is no error variant in the
 * payload and no terminal item after the last value.
 */

import type { ModalityValue } from './artifacts'
import type { ContractResult, EngineInvokeOptions, EngineLifecycle, GenerateEvent } from './lifecycle'
import type { InferenceEngineManifest } from './manifest'
import type { Modality } from './taxonomy'

import { InferenceContractError, unwrapContractResult } from './lifecycle'

/** One item of a stream. */
export interface Progress<M extends Modality, V = ModalityValue[M]> {
  readonly value: V
  /**
   * Marks the final item.
   *
   * A unary engine yields exactly one item, with `true`; a continuous stream never
   * sets it. Nothing here enforces the pairing — a consumer that reads a
   * measurement decides for itself what an unmarked stream means.
   */
  readonly done: boolean
}

/**
 * The iterator an engine returns.
 *
 * `break` in `for await` calls `return()`, so the engine's own `finally` releases
 * the GPU slot: stopping a stream needs no abort signal.
 */
export type EngineStream<M extends Modality, V = ModalityValue[M]> = AsyncIterableIterator<Progress<M, V>>

/**
 * What an engine is: a manifest and one way to run it.
 *
 * `kind` and `shape` stay on the manifest as data — the directory queries by them,
 * and `findEngines` narrows the value type from `writes` — but they no longer pick
 * a method: every kind answers `invoke`.
 *
 * Declared as a function property rather than a method: an interface of properties
 * is what a concrete engine extends, and a redeclared `manifest` narrows without
 * the two declarations having to be identical.
 */
export interface InferenceEngine<M extends Modality = Modality, In = unknown, V = ModalityValue[M]> extends EngineLifecycle {
  readonly manifest: InferenceEngineManifest
  /**
   * Run one inference.
   *
   * Loads on demand. A load failure rejects the stream — `LOAD_FAILED`, or the
   * code the failure carries (`OOM`, `DEVICE_LOST`) — rather than yielding an
   * item, so there is one failure path for every stage.
   */
  invoke: (input: In, options?: EngineInvokeOptions) => EngineStream<M, V>
}

/**
 * An engine with its payload and its value erased.
 *
 * What the directory loads and holds: a registration is written once, before any
 * engine is chosen, so it cannot name a concrete input. `any` rather than
 * `unknown` because the payload sits in a contravariant position — an
 * `InferenceEngine<'audio', KokoroConvertInput>` is assignable to
 * `InferenceEngine<Modality, unknown>` only if the parameter accepts everything,
 * and the registry never reads a payload through this type.
 */
export type EngineRuntime = InferenceEngine<Modality, any, any>

/**
 * Drain a stream to its final value.
 *
 * Reads until an item is marked `done` and answers its value. A stream that ends
 * without one is a contract violation rather than a silent `undefined` — the
 * engine produced no answer at all, which the caller must see.
 *
 * NOTICE: `done: true` is *yielded*, not returned. `for await` discards a
 * generator's return value, so a terminal delivered by `return` would be invisible
 * to every consumer.
 *
 * NOTICE: `manifest.shape` is deliberately not consulted. A `continuous` stream
 * never marks `done`, so this answers its last reading; a caller that must not
 * treat a measurement as an answer checks the manifest itself.
 *
 * NOTICE: progress is not an item. A long-running stream reports it through the
 * `onProgress` of the invoke that created it, so a caller that wants to paint a
 * percentage passes that option to `invoke` and settles the stream it returns.
 */
export async function settle<M extends Modality, V = ModalityValue[M]>(
  stream: EngineStream<M, V>,
): Promise<V> {
  let last: V | undefined

  for await (const progress of stream) {
    last = progress.value
    if (progress.done)
      break
  }

  if (last === undefined) {
    throw new InferenceContractError({
      code: 'INFERENCE_FAILED',
      message: 'inference stream ended without a value',
      recoverable: false,
    })
  }

  return last
}

/** The shape an adapter has: one call in, one stream out. */
export type Invoker<M extends Modality, In, V> = (input: In, options?: EngineInvokeOptions) => EngineStream<M, V>

/**
 * Adapt a call that answers once into a one-item stream.
 *
 * This is the whole of what a converter or a decider has to write: the artifact is
 * the item, marked `done`. A failure rejects with the code it carries, because
 * `unwrapContractResult` is what keeps `CANCELLED` recognizable as `AbortError`.
 */
export function unary<M extends Modality, In, V>(
  run: (input: In, options?: EngineInvokeOptions) => Promise<ContractResult<V>>,
): Invoker<M, In, V> {
  return async function* (input, options) {
    yield { value: unwrapContractResult(await run(input, options)), done: true }
  }
}

/**
 * Adapt a text generator: each delta is an item, the joined text closes the stream.
 *
 * A consumer watching the answer appends items; a consumer that only wants the
 * answer reads the item marked `done` (which carries the whole text, so it never
 * has to reassemble). The generator's own `progress` events are not items — they
 * carry no text — so they are forwarded to the caller's `onProgress` instead.
 */
export function fromText<In>(
  run: (input: In, options?: EngineInvokeOptions) => AsyncIterable<GenerateEvent<string>>,
): Invoker<'text', In, string> {
  return async function* (input, options) {
    for await (const event of run(input, options)) {
      if (event.type === 'progress') {
        options?.onProgress?.(event.progress)
      }
      else if (event.type === 'delta') {
        yield { value: event.text, done: false }
      }
      else if (event.type === 'result') {
        yield { value: event.value, done: true }
      }
      else if (event.type === 'error') {
        throw new InferenceContractError(event.error)
      }
    }
  }
}

/**
 * Adapt a generator whose artifact arrives whole, mapping it to its modality value.
 *
 * The pipeline's stages are not items either: they are forwarded to the caller's
 * `onProgress`, which is the one channel for "how far along is this". A
 * geometry-heavy producer (flowmdm's diffusion loop) therefore yields one item,
 * which is what its caller reads anyway.
 */
export function fromGenerate<M extends Modality, In, T, V = T>(
  run: (input: In, options?: EngineInvokeOptions) => AsyncIterable<GenerateEvent<T>>,
  adapt: (result: T) => V = result => result as unknown as V,
): Invoker<M, In, V> {
  return async function* (input, options) {
    for await (const event of run(input, options)) {
      if (event.type === 'progress') {
        options?.onProgress?.(event.progress)
      }
      else if (event.type === 'result') {
        yield { value: adapt(event.value), done: true }
      }
      else if (event.type === 'error') {
        throw new InferenceContractError(event.error)
      }
    }
  }
}
