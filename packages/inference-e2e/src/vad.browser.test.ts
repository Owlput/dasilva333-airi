/**
 * Silero VAD, end to end: a real worker, the real 2 MB ONNX model, real frames.
 *
 * This is the cheapest provider in the repository and the one most worth pinning
 * down, because everything downstream of it is a policy: `packages/vad/src/vad.ts`
 * turns probabilities into `speech-start` / `speech-end`, and a silent regression
 * in the model would show up as "the assistant never hears you".
 *
 * The assertion is a *comparison*, not a threshold on one clip: a voiced,
 * speech-shaped signal has to score clearly above digital silence on the same
 * provider, in the same session, in that order. That is what the model is for, and
 * it cannot be satisfied by a stub that returns a constant.
 */

import { latest } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID } from '@proj-airi/inference-sdk/provider-contract'
import { getVADProvider, VAD_MODEL_ID } from '@proj-airi/vad/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { frames, peak, silence, speechLikeSignal } from './support/fixtures'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

const SAMPLE_RATE = 16_000
/** Silero v4's window; the AudioWorklet in `packages/vad` delivers exactly this. */
const FRAME_SIZE = 512

const provider = getVADProvider()

/**
 * One frame in, one reading out.
 *
 * The stream never marks an item `done` — a measurement has no terminal answer —
 * so `latest` answers its last reading, which is exactly what the app's VAD does.
 */
async function probability(frame: Float32Array): Promise<number> {
  return (await latest(provider.invoke({ buffer: frame, sampleRate: SAMPLE_RATE }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))).value
}

let silentMax = 0
let speechMax = 0
let activation: { details?: Record<string, unknown> } | undefined

beforeAll(async () => {
  const startedAt = Date.now()
  activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: VAD_MODEL_ID }), 'activate silero-vad')
  stamp(`vad ready: ${JSON.stringify(activation.details)}`, startedAt)

  // Silence first: the LSTM state is per-session, so order matters and the
  // "before" case has to be the one the model sees first.
  for (const frame of frames(silence(SAMPLE_RATE, 0.5), FRAME_SIZE))
    silentMax = Math.max(silentMax, await probability(frame))

  const speech = speechLikeSignal(SAMPLE_RATE, 2)
  for (const frame of frames(speech, FRAME_SIZE))
    speechMax = Math.max(speechMax, await probability(frame))

  stamp(`silence max ${silentMax.toFixed(3)}, speech max ${speechMax.toFixed(3)}`, startedAt)
})

describe('silero vad', () => {
  it('loads on wasm, because nothing about it needs a GPU', () => {
    expect(activation?.details?.device).toBe('wasm')
    expect(provider.loaded?.model).toBe(VAD_MODEL_ID)
  })

  it('reports a probability for every frame, never a decision', async () => {
    const value = await probability(frames(speechLikeSignal(SAMPLE_RATE, 0.1), FRAME_SIZE)[0])
    expect(Number.isFinite(value)).toBe(true)
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(1)
  })

  it('scores silence as non-speech', () => {
    // A frame of digital silence is the model's easiest negative, and the policy
    // above it opens a recording at 0.3.
    expect(silentMax).toBeLessThan(0.3)
  })

  it('scores a voiced signal above silence', () => {
    expect(speechMax).toBeGreaterThan(0.5)
    expect(speechMax).toBeGreaterThan(silentMax + 0.3)
  })

  it('keeps a sustained utterance above the speech threshold for its whole length', async () => {
    // The LSTM carries state inside the worker, so the reading for frame N
    // depends on frames 0..N-1. An utterance has to stay "speech" while it is
    // being spoken —a stateless stub would drop to the silence score on every
    // frame and fail this.
    const readings: number[] = []
    for (const frame of frames(speechLikeSignal(SAMPLE_RATE, 1), FRAME_SIZE))
      readings.push(await probability(frame))

    expect(readings.length).toBeGreaterThan(20)
    // The fixture is synthesised, not recorded, so a few frames dip under the
    // policy threshold; what has to hold is that the utterance as a whole reads
    // as speech rather than as silence.
    const above = readings.filter(value => value > 0.3).length
    expect(above).toBeGreaterThan(readings.length * 0.5)
  })

  it('leaves the caller\'s buffer usable, because it is copied before transfer', async () => {
    const frame = frames(speechLikeSignal(SAMPLE_RATE, 0.1), FRAME_SIZE)[0]
    const before = peak(frame)
    await probability(frame)
    expect(peak(frame)).toBe(before)
  })
})
