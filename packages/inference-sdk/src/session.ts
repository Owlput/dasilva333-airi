/**
 * One session, fed by a stream of inputs — the caller's half of a duplex provider.
 *
 * Each source item becomes one `invoke` under the same `ProviderInvokeOptions.session`
 * key, and the next item is pulled only after the previous call's stream ended.
 * How long a session lives, and when it is over, belongs to the provider.
 */

import type { ProviderInvokeOptions } from './provider-contract/lifecycle'
import type { InferenceProvider, ProviderStream } from './provider-contract/stream'
import type { Modality } from './provider-contract/taxonomy'

/**
 * Run a stream of inputs as one session.
 *
 * `session` is the key the provider groups the calls by, the caller's to choose and
 * keep stable. Other options reach every call unchanged — including `profileId`,
 * which every call needs — and `break` returns both the open call and the source.
 */
export async function* invokeSession<M extends Modality, In, V>(
  provider: InferenceProvider<M, In, V>,
  session: string,
  inputs: AsyncIterable<In>,
  options: ProviderInvokeOptions,
): ProviderStream<M, V> {
  for await (const input of inputs) {
    yield* provider.invoke(input, { ...options, session })
  }
}
