/**
 * Small helpers shared by every engine suite.
 *
 * The engine interfaces return `ContractResult` rather than throwing, so a
 * failing assertion has to print the engine's own code and message — otherwise a
 * 30-second model load fails as `expected false to be true`. These helpers make
 * the failure say what happened.
 */

import type { ContractResult, GenerateEvent } from '@proj-airi/inference-sdk/engine-contract'

/** Unwrap a contract result, failing with the engine's own code and message. */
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

export interface GeneratorRun<T> {
  /** Every incremental text piece the stream produced. */
  deltas: string[]
  /** The terminal artifact, or `undefined` when the stream failed first. */
  value: T | undefined
  /** The failure the stream reported, if any. */
  error: GenerateEvent<T> extends { type: 'error', error: infer E } ? E : never
  /** How many progress events arrived. */
  progressEvents: number
  /** The message of each progress event, in order; engines log through these. */
  progressMessages: string[]
}

/**
 * Drain a generator into buckets.
 *
 * A generator that ends without a `result` is a contract violation, not an empty
 * answer, and this keeps those apart: `value === undefined && error === undefined`
 * is exactly that violation, which a caller can assert on.
 */
export async function collectGenerated<T>(events: AsyncIterable<GenerateEvent<T>>): Promise<GeneratorRun<T>> {
  const run: GeneratorRun<T> = { deltas: [], value: undefined, error: undefined as never, progressEvents: 0, progressMessages: [] }
  for await (const event of events) {
    if (event.type === 'delta') {
      run.deltas.push(event.text)
    }
    else if (event.type === 'progress') {
      run.progressEvents += 1
      if (event.progress.message)
        run.progressMessages.push(event.progress.message)
    }
    else if (event.type === 'error') {
      run.error = event.error as never
    }
    else if (event.type === 'result') {
      run.value = event.value
    }
  }
  return run
}
