/**
 * One session, fed by a stream of inputs — the caller's half of a duplex engine.
 *
 * Each source item becomes one `invoke` under the same `EngineInvokeOptions.session`
 * key, and the next item is pulled only after the previous call's stream ended.
 * How long a session lives, and when it is over, belongs to the engine.
 */

import type { EngineInvokeOptions } from './engine-contract/lifecycle'
import type { EngineStream, InferenceEngine } from './engine-contract/stream'
import type { Modality } from './engine-contract/taxonomy'

/**
 * Run a stream of inputs as one session.
 *
 * `session` is the key the engine groups the calls by, the caller's to choose and
 * keep stable. Other options reach every call unchanged; `break` returns both the
 * open call and the source.
 */
export async function* invokeSession<M extends Modality, In, V>(
  engine: InferenceEngine<M, In, V>,
  session: string,
  inputs: AsyncIterable<In>,
  options?: EngineInvokeOptions,
): EngineStream<M, V> {
  for await (const input of inputs) {
    yield* engine.invoke(input, { ...options, session })
  }
}
