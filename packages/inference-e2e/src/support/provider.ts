/**
 * Small helpers shared by every provider suite.
 *
 * A provider answers one stream of `{ value, done }`, and a load or a call that
 * fails rejects with an `InferenceContractError` carrying the provider's own code
 * and message — otherwise a 30-second model load fails as `expected false to be
 * true`. These helpers make the failure say what happened, and collect a stream
 * into the buckets a suite asserts on.
 */

import type { ProgressPayload } from '@proj-airi/inference-sdk/protocol'
import type { ContractResult, Modality, ProviderStream } from '@proj-airi/inference-sdk/provider-contract'

/** Unwrap a contract result, failing with the provider's own code and message. */
export function expectOk<T>(result: ContractResult<T>, what: string): T {
  if (!result.ok) {
    const { code, message } = result.error
    throw new Error(`${what} failed with ${code}: ${message}`)
  }
  return result.value
}

/** Milliseconds since a start stamp, for the log lines between assertions. */
export function elapsed(startedAt: number): string {
  return `${((Date.now() - startedAt) / 1000).toFixed(1)}s`
}

/** Log a step with its cost, so a slow load is visible while it happens. */
export function stamp(label: string, startedAt: number): void {
  console.info(`[inference-e2e] ${label} (+${elapsed(startedAt)})`)
}

export interface StreamRun<T> {
  /** Every item the stream yielded before its final one — deltas, in order. */
  items: T[]
  /** The item marked `done`, or `undefined` when the stream ended without one. */
  value: T | undefined
  /** How many progress reports the call saw. */
  progressEvents: number
  /** The message of each progress report, in order; providers log their stages through these. */
  progressMessages: string[]
}

/**
 * Drain a provider stream into the buckets a suite asserts on.
 *
 * The callback opens the stream because progress is an option of the `invoke` that
 * created it, never an item of the stream itself: that option is the only channel,
 * so it has to be handed in at the call.
 *
 * A stream that ends without a `done` item answers `value: undefined`, which is a
 * contract violation a caller can assert on. A call that fails rejects and fails
 * the test with the provider's own code and message.
 */
export async function collectStream<M extends Modality, V>(
  open: (onProgress: (progress: ProgressPayload) => void) => ProviderStream<M, V>,
): Promise<StreamRun<V>> {
  const items: V[] = []
  const progressMessages: string[] = []
  let value: V | undefined
  let progressEvents = 0

  for await (const item of open((progress) => {
    progressEvents += 1
    if (progress.message)
      progressMessages.push(progress.message)
  })) {
    if (item.done)
      value = item.value
    else
      items.push(item.value)
  }

  return {
    items,
    value,
    progressEvents,
    progressMessages,
  }
}
