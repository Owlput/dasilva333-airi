/**
 * Reading an engine stream: the caller's half, kept out of the contract.
 *
 * `./engine-contract` says how an engine answers — one `EngineStream` of
 * `Progress` items, the last one marked `done`. It does not say how a caller
 * should read one, because there is no single answer: a unary engine's done item
 * is its result, a continuous engine never marks one, and a progressive stream
 * is last-write-wins. So this module offers the two readers and lets the caller
 * choose:
 *
 * - {@link settle} stops at the item marked `done` and answers it. A stream that
 *   ends without one is a failure, because the engine promised an answer and did
 *   not deliver it. This is the reader for `unary`, `streaming` and `progressive`
 *   engines.
 * - {@link latest} answers the last value whether or not one is marked. This is
 *   what a `continuous` engine means (VAD: one reading per frame, no terminal),
 *   and what a last-write-wins consumer of a progressive stream wants.
 *
 * Neither is a member of `InferenceEngine`: the engine declares its shape, the
 * caller decides how to read it. A consumer that needs the items themselves — a
 * transcript being painted, a caption stream — iterates the iterator directly and
 * calls neither.
 */

import type { ModalityValue } from './engine-contract/artifacts'
import type { EngineStream } from './engine-contract/stream'
import type { Modality } from './engine-contract/taxonomy'

import { InferenceContractError } from './engine-contract/lifecycle'

/**
 * Drain a stream to the item marked `done`.
 *
 * The engine's promise is that an answer is marked; a stream that ends without
 * one produced no answer, and that is an `INFERENCE_FAILED` rather than the last
 * partial item dressed up as the result. Cancellation is the iterator's own:
 * returning from the loop calls `return()`, so the engine's `finally` releases
 * its GPU slot.
 */
export async function settle<M extends Modality, V = ModalityValue[M]>(
  stream: EngineStream<M, V>,
): Promise<V> {
  for await (const progress of stream) {
    if (progress.done)
      return progress.value
  }

  throw new InferenceContractError({
    code: 'INFERENCE_FAILED',
    message: 'inference stream ended without a done item',
    recoverable: false,
  })
}

/**
 * Drain a stream to its last value, whether or not one is marked `done`.
 *
 * Last-write-wins: later items supersede earlier ones. A continuous engine never
 * marks a terminal, so this answers its most recent reading — a measurement, not
 * an answer; a caller that must not treat a reading as an answer checks the
 * manifest's `shape`.
 */
export async function latest<M extends Modality, V = ModalityValue[M]>(
  stream: EngineStream<M, V>,
): Promise<V> {
  let last: V | undefined

  for await (const progress of stream) {
    last = progress.value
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
