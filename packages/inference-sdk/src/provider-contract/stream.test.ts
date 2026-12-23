import type { Artifact, AudioClip, MotionClip, SignalSample } from './artifacts'
import type { GenerateEvent } from './lifecycle'
import type { Progress } from './stream'

import { describe, expect, expectTypeOf, it } from 'vitest'

import { settle } from '../consume'
import { InferenceContractError } from './lifecycle'
import { DEFAULT_PROVIDER_PROFILE_ID } from './profile'
import { fromGenerate, fromText, unary } from './stream'

/** Every call names a profile; these adapters have nothing to configure. */
const callOptions = { profileId: DEFAULT_PROVIDER_PROFILE_ID }

describe('provider stream', () => {
  it('adapts a call that answers once into a one-item stream', async () => {
    const invoker = unary<'text', string, string>(async () => ({ ok: true, value: 'answered' }))

    await expect(settle(invoker('ask', callOptions))).resolves.toBe('answered')
  })

  it('adapts a text generator into deltas plus one done item carrying the answer', async () => {
    const generate = async function* (): AsyncIterable<GenerateEvent<string>> {
      yield {
        type: 'progress',
        progress: { phase: 'inference', percent: 10 },
      }
      yield { type: 'delta', text: 'hel' }
      yield { type: 'delta', text: 'lo' }
      yield { type: 'result', value: 'hello' }
    }

    const seen: Array<Progress<'text'>> = []
    const reported: number[] = []
    for await (const item of fromText(generate)('ask', {
      ...callOptions,
      onProgress: p => reported.push(p.percent),
    }))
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
    await expect(settle(fromText(generate)('ask', callOptions))).resolves.toBe('hello')
  })

  it('rejects with the failure a generator reports inside its own stream', async () => {
    const generate = async function* (): AsyncIterable<GenerateEvent<string>> {
      yield { type: 'delta', text: 'partial' }
      yield {
        type: 'error',
        error: { behavior: 'retry', code: 'TIMEOUT', message: 'worker wedged' },
      }
    }
    const failure = await settle(fromText(generate)('ask', callOptions)).catch(error => error)

    expect(failure).toBeInstanceOf(InferenceContractError)
    expect(failure.code).toBe('TIMEOUT')
  })

  it('drops generation progress from the items and reports it on the invoke instead', async () => {
    const generate = async function* (): AsyncIterable<GenerateEvent<MotionClip>> {
      yield {
        type: 'progress',
        progress: { phase: 'inference', percent: 50 },
      }
      yield {
        type: 'progress',
        progress: { phase: 'inference', percent: 100 },
      }
      yield {
        type: 'result',
        value: {
          features: new Float32Array([1, 2]),
          seqLen: 2,
        },
      }
    }

    const reported: number[] = []
    const artifact = await settle(fromGenerate<'motion', string, MotionClip>(generate)('walk', {
      ...callOptions,
      onProgress: p => reported.push(p.percent),
    }))

    expect(reported).toEqual([50, 100])
    expect(artifact).toEqual({
      features: new Float32Array([1, 2]),
      seqLen: 2,
    })
  })

  it('maps the artifact it was handed to the modality value a generator promises', async () => {
    // Kokoro's shape: the worker answers samples, the contract answers a clip. The
    // adapter is where those two names meet, so it is the thing under test.
    const generate = async function* (): AsyncIterable<GenerateEvent<Float32Array>> {
      yield {
        type: 'result',
        value: new Float32Array([0.5]),
      }
    }

    const clip = await settle(fromGenerate<'audio', string, Float32Array, AudioClip>(
      generate,
      samples => ({ samples, sampleRate: 24_000, channels: 1 }),
    )('speak', callOptions))

    expect(clip).toEqual({
      samples: new Float32Array([0.5]),
      sampleRate: 24_000,
      channels: 1,
    })
  })

  it('maps each modality to one value type', () => {
    expectTypeOf<Artifact<'text'>>().toEqualTypeOf<string>()
    expectTypeOf<Artifact<'audio'>>().toEqualTypeOf<AudioClip>()
    expectTypeOf<Artifact<'image'>>().toEqualTypeOf<ImageData>()
    expectTypeOf<Artifact<'video'>>().toEqualTypeOf<never>()
    expectTypeOf<Artifact<'vector'>>().toEqualTypeOf<Float32Array>()
    expectTypeOf<Artifact<'motion'>>().toEqualTypeOf<MotionClip>()
    expectTypeOf<Artifact<'label'>>().toEqualTypeOf<unknown>()
    expectTypeOf<Artifact<'chat'>>().toEqualTypeOf<unknown>()
    expectTypeOf<Artifact<'signal'>>().toEqualTypeOf<SignalSample>()
  })
})
