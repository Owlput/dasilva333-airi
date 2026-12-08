/**
 * One session, fed by a stream of inputs — the caller's half of a duplex engine.
 *
 * `invoke` is one call. An engine that keeps state between calls — a recognition
 * stream, a provider's server-side conversation, a speech session that must know
 * which utterance a chunk continues — needs the caller to say which continuity a
 * call belongs to, and that is `EngineInvokeOptions.session`. This helper is the
 * whole conversion: every item the source yields becomes one `invoke` carrying the
 * same key, and the items of each call are forwarded as they arrive.
 *
 * Nothing else is decided here. How many calls a session takes, how long it lives,
 * when it is over — that is the engine's, because only it knows what is on the
 * other end. The helper never times a session out, never closes one explicitly,
 * and never shares a key between two sources.
 *
 * The calls are made one at a time: the next input is pulled only once the
 * previous call's stream ended, so the source's pace is the session's pace and no
 * call piles up behind another. That is the shape a stream of turns has — a
 * conversation, a dictation split into utterances — and it is why this is not a
 * fan-out: an engine whose call stays open for the whole session is a subscription
 * the caller holds, not a call per item, and it feeds itself.
 *
 * `break` propagates to both ends: the open call's `return()` runs and the source's
 * `return()` runs, so a cancelled session stops where it is.
 */

import type { EngineInvokeOptions } from './engine-contract/lifecycle'
import type { EngineStream, InferenceEngine } from './engine-contract/stream'
import type { Modality } from './engine-contract/taxonomy'

/**
 * Run a stream of inputs as one session.
 *
 * `session` is the key the engine groups the calls by; it is the caller's to
 * choose and to keep stable for as long as the conversation lasts. The caller's
 * other options — cancellation, progress — reach every call unchanged.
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
