/**
 * Reading a provider stream: the caller's half, kept out of the contract.
 *
 * `./provider-contract` says how a provider answers — one `ProviderStream` of
 * `Progress` items, the last one marked `done`. It does not say how a caller
 * should read one, because there is no single answer: a unary provider's done item
 * is its result, a continuous provider never marks one, and a progressive stream
 * is last-write-wins. So this module offers the two readers and lets the caller
 * choose:
 *
 * - {@link settle} stops at the item marked `done` and answers it. A stream that
 *   ends without one is a failure, because the provider promised an answer and did
 *   not deliver it. This is the reader for `unary`, `streaming` and `progressive`
 *   providers.
 * - {@link latest} answers the last value whether or not one is marked. This is
 *   what a `continuous` provider means (VAD: one reading per frame, no terminal),
 *   and what a last-write-wins consumer of a progressive stream wants.
 *
 * Neither is a member of `InferenceProvider`: the provider declares its shape, the
 * caller decides how to read it. A consumer that needs the items themselves — a
 * transcript being painted, a caption stream — iterates the iterator directly and
 * calls neither.
 */

import type { ModalityValue } from './provider-contract/artifacts'
import type { ProviderStream } from './provider-contract/stream'
import type { Modality } from './provider-contract/taxonomy'

import { InferenceContractError } from './provider-contract/lifecycle'

/**
 * Drain a stream to the item marked `done`.
 *
 * The provider's promise is that an answer is marked; a stream that ends without
 * one produced no answer, and that is an `INFERENCE_FAILED` rather than the last
 * partial item dressed up as the result. Cancellation is the iterator's own:
 * returning from the loop calls `return()`, so the provider's `finally` releases
 * its GPU slot.
 */
export async function settle<M extends Modality, V = ModalityValue[M]>(
  stream: ProviderStream<M, V>,
): Promise<V> {
  for await (const progress of stream) {
    if (progress.done)
      return progress.value
  }

  throw new InferenceContractError({
    behavior: 'stop',
    code: 'INFERENCE_FAILED',
    message: 'inference stream ended without a done item',
  })
}

/**
 * Drain a stream to its last value, whether or not one is marked `done`.
 *
 * Last-write-wins: later items supersede earlier ones. A continuous provider never
 * marks a terminal, so this answers its most recent reading — a measurement, not
 * an answer; a caller that must not treat a reading as an answer checks the
 * manifest's `shape`.
 */
export async function latest<M extends Modality, V = ModalityValue[M]>(
  stream: ProviderStream<M, V>,
): Promise<V> {
  let last: V | undefined

  for await (const progress of stream) {
    last = progress.value
  }

  if (last === undefined) {
    throw new InferenceContractError({
      behavior: 'stop',
      code: 'INFERENCE_FAILED',
      message: 'inference stream ended without a value',
    })
  }

  return last
}
