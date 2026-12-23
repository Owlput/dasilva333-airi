import type { ModalityValue } from './provider-contract/artifacts'
import type { Progress, ProviderStream } from './provider-contract/stream'
import type { Modality } from './provider-contract/taxonomy'

import { describe, expect, it } from 'vitest'

import { latest, settle } from './consume'
import { InferenceContractError } from './provider-contract/lifecycle'

/** A unary provider: exactly one item, marked done. */
function unaryStream<M extends Modality>(value: ModalityValue[M]): ProviderStream<M> {
  return (async function* () {
    yield { value, done: true }
  })()
}

/** A stream of literal items, for the multi-item and continuous cases. */
function items<M extends Modality>(...progress: Array<Progress<M>>): ProviderStream<M> {
  return (async function* () {
    yield* progress
  })()
}

describe('settle', () => {
  it('answers a unary provider with its single item', async () => {
    await expect(settle(unaryStream('hello'))).resolves.toBe('hello')
  })

  it('stops at the item marked done, ignoring anything after it', async () => {
    const stream = items<'text'>(
      { value: 'he', done: false },
      { value: 'llo', done: true },
      { value: 'never read', done: true },
    )

    await expect(settle(stream)).resolves.toBe('llo')
  })

  it('refuses a stream that ends without a done item', async () => {
    // The provider promised an answer and did not mark one: the last partial item
    // must not be dressed up as the result.
    const stream = items<'text'>(
      { value: 'partial', done: false },
      { value: 'more', done: false },
    )

    const failure = await settle(stream).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
    expect(failure.message).toMatch(/done item/)
  })

  it('refuses an empty stream', async () => {
    const empty = (async function* () {})()
    const failure = await settle<'text'>(empty).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
  })

  it('lets a rejection out of the iterator instead of wrapping it', async () => {
    const failing = (async function* () {
      yield { value: 'partial', done: false }
      throw new InferenceContractError({ behavior: 'fallback', code: 'OOM', message: 'vram' })
    })()

    const failure = await settle<'text'>(failing).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('OOM')
  })

  it('cancels through return(), so the provider finally runs on a break', async () => {
    // This is what replaces an abort signal: stopping the read stops the work.
    let released = false
    const stream: ProviderStream<'text'> = (async function* () {
      try {
        yield { value: 'a', done: false }
        yield { value: 'b', done: true }
      }
      finally {
        released = true
      }
    })()

    await expect(settle(stream)).resolves.toBe('b')
    expect(released).toBe(true)
  })
})

describe('latest', () => {
  it('answers a stream that never marks done with its last reading', async () => {
    // A continuous stream has no terminal by definition, so the most recent
    // reading is the answer — a measurement, not an answer to a question.
    const stream = items<'signal'>(
      {
        value: { at: -1 as const, value: 0.25 },
        done: false,
      },
      {
        value: { at: -1 as const, value: 0.5 },
        done: false,
      },
    )

    await expect(latest(stream)).resolves.toEqual({ at: -1, value: 0.5 })
  })

  it('answers the last value when items are marked done', async () => {
    const stream = items<'text'>(
      { value: 'first', done: true },
      { value: 'second', done: true },
    )

    await expect(latest(stream)).resolves.toBe('second')
  })

  it('refuses a stream that ends without a value', async () => {
    const empty = (async function* () {})()
    const failure = await latest<'text'>(empty).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
    expect(failure.message).toMatch(/without a value/)
  })

  it('lets a rejection out of the iterator instead of wrapping it', async () => {
    const failing = (async function* () {
      yield { value: 'partial', done: false }
      throw new InferenceContractError({ behavior: 'cancel', code: 'CANCELLED', message: 'aborted' })
    })()

    const failure = await latest<'text'>(failing).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('CANCELLED')
  })
})
