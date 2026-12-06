import type { Artifact, AudioClip, ModalityValue, MotionClip, SignalSample } from './artifacts'
import type { GenerateEvent } from './lifecycle'
import type { EngineStream, Progress } from './stream'
import type { Modality } from './taxonomy'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { InferenceContractError } from './lifecycle'
import { fromGenerate, fromText, settle, unary } from './stream'

/** A unary engine: exactly one item, marked done. */
function unaryStream<M extends Modality>(value: ModalityValue[M]): EngineStream<M> {
  return (async function* () {
    yield { value, done: true }
  })()
}

/** A stream of literal items, for the multi-item and continuous cases. */
function items<M extends Modality>(...progress: Array<Progress<M>>): EngineStream<M> {
  return (async function* () {
    yield* progress
  })()
}

describe('engine stream', () => {
  it('answers a unary engine with its single item', async () => {
    await expect(settle(unaryStream('hello'))).resolves.toBe('hello')
  })

  it('drains a multi-item stream to the item marked done', async () => {
    const stream = items<'text'>(
      { value: 'he', done: false },
      { value: 'llo', done: true },
      { value: 'never read', done: true },
    )

    await expect(settle(stream)).resolves.toBe('llo')
  })

  it('answers a stream that never marks done with its last reading, not an error', async () => {
    // A continuous stream has no terminal by definition. `settle` does not consult
    // the manifest, so it answers the last reading — documented in the source, and
    // pinned here so the choice cannot change silently.
    const stream = items<'signal'>(
      { value: { at: -1, value: 0.25 }, done: false },
      { value: { at: -1, value: 0.5 }, done: false },
    )

    await expect(settle(stream)).resolves.toEqual({ at: -1, value: 0.5 })
  })

  it('refuses a stream that ends without a value instead of answering undefined', async () => {
    const empty = (async function* () {})()
    const failure = await settle<'text'>(empty).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('INFERENCE_FAILED')
    expect(failure.message).toMatch(/ended without a value/)
  })

  it('lets a rejection out of the iterator instead of wrapping it', async () => {
    const failing = (async function* () {
      yield { value: 'partial', done: false }
      throw new InferenceContractError({ code: 'OOM', message: 'vram', recoverable: false })
    })()
    const failure = await settle<'text'>(failing).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('OOM')
  })

  it('cancels through return(), so the engine finally runs on a break', async () => {
    // This is what replaces an abort signal: stopping the read stops the work.
    let released = false
    const stream: EngineStream<'text'> = (async function* () {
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

  it('adapts a call that answers once into a one-item stream', async () => {
    const invoker = unary<'text', string, string>(async () => ({ ok: true, value: 'answered' }))

    await expect(settle(invoker('ask'))).resolves.toBe('answered')
  })

  it('adapts a text generator into deltas plus one done item carrying the answer', async () => {
    const generate = async function* (): AsyncIterable<GenerateEvent<string>> {
      yield { type: 'progress', progress: { phase: 'inference', percent: 10 } }
      yield { type: 'delta', text: 'hel' }
      yield { type: 'delta', text: 'lo' }
      yield { type: 'result', value: 'hello' }
    }

    const seen: Array<Progress<'text'>> = []
    const reported: number[] = []
    for await (const item of fromText(generate)('ask', { onProgress: p => reported.push(p.percent) }))
      seen.push(item)

    // Progress carries no text, so it is not an item: it reaches the invoke's
    // `onProgress`, which is the one channel for "how far along". The deltas are
    // items, and the last one repeats the whole answer marked `done` so a consumer
    // that only wants the text never reassembles it.
    expect(seen).toEqual([
      { value: 'hel', done: false },
      { value: 'lo', done: false },
      { value: 'hello', done: true },
    ])
    expect(reported).toEqual([10])
    await expect(settle(fromText(generate)('ask'))).resolves.toBe('hello')
  })

  it('rejects with the failure a generator reports inside its own stream', async () => {
    const generate = async function* (): AsyncIterable<GenerateEvent<string>> {
      yield { type: 'delta', text: 'partial' }
      yield { type: 'error', error: { code: 'TIMEOUT', message: 'worker wedged', recoverable: true } }
    }
    const failure = await settle(fromText(generate)('ask')).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('TIMEOUT')
  })

  it('drops generation progress from the items and reports it on the invoke instead', async () => {
    const generate = async function* (): AsyncIterable<GenerateEvent<MotionClip>> {
      yield { type: 'progress', progress: { phase: 'inference', percent: 50 } }
      yield { type: 'progress', progress: { phase: 'inference', percent: 100 } }
      yield { type: 'result', value: { features: new Float32Array([1, 2]), seqLen: 2 } }
    }

    const reported: number[] = []
    const artifact = await settle(fromGenerate<'motion', string, MotionClip>(generate)('walk', {
      onProgress: p => reported.push(p.percent),
    }))

    expect(reported).toEqual([50, 100])
    expect(artifact).toEqual({ features: new Float32Array([1, 2]), seqLen: 2 })
  })

  it('maps the artifact it was handed to the modality value a generator promises', async () => {
    // Kokoro's shape: the worker answers samples, the contract answers a clip. The
    // adapter is where those two names meet, so it is the thing under test.
    const generate = async function* (): AsyncIterable<GenerateEvent<Float32Array>> {
      yield { type: 'result', value: new Float32Array([0.5]) }
    }

    const clip = await settle(fromGenerate<'audio', string, Float32Array, AudioClip>(
      generate,
      samples => ({ samples, sampleRate: 24_000, channels: 1 }),
    )('speak'))

    expect(clip).toEqual({ samples: new Float32Array([0.5]), sampleRate: 24_000, channels: 1 })
  })

  it('maps each modality to one value type', () => {
    expectTypeOf<Artifact<'text'>>().toEqualTypeOf<string>()
    expectTypeOf<Artifact<'audio'>>().toEqualTypeOf<AudioClip>()
    expectTypeOf<Artifact<'image'>>().toEqualTypeOf<ImageData>()
    expectTypeOf<Artifact<'video'>>().toEqualTypeOf<never>()
    expectTypeOf<Artifact<'vector'>>().toEqualTypeOf<Float32Array>()
    expectTypeOf<Artifact<'motion'>>().toEqualTypeOf<MotionClip>()
    expectTypeOf<Artifact<'label'>>().toEqualTypeOf<unknown>()
    expectTypeOf<Artifact<'signal'>>().toEqualTypeOf<SignalSample>()
  })
})
