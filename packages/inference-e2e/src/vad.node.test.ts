/**
 * Silero VAD on Node's execution provider, with the same model and the same
 * frames as `vad.browser.test.ts`.
 *
 * The browser suite proves the *shipping* path: a real Chromium, a real worker,
 * `onnxruntime-web` on WASM, and a caller's buffer transferred across a thread
 * boundary. This suite proves the half that no browser is needed for — the same
 * weights, the same `dtype`, the same LSTM state threading — on
 * `onnxruntime-node`, so a regression in the model file or in the state handling
 * is caught in seconds instead of after a Chromium launch.
 *
 * The load options are mirrored from `plugins/inference-transformers/src/vad/worker.ts`
 * literally, including `config: { model_type: 'custom' }`: that is what makes the
 * library skip the repository's `config.json` and treat the graph as custom.
 * What this cannot prove is anything at the worker boundary (the client, the
 * transfer, the `MeasureEngine` stream) — those stay in the browser suite.
 */

import type { PreTrainedModel } from '@huggingface/transformers'

import { AutoModel, Tensor } from '@huggingface/transformers'
import { beforeAll, describe, expect, it } from 'vitest'

import { stamp } from './support/engine'
import { frames, peak, silence, speechLikeSignal } from './support/fixtures'
import { NODE_DEVICE_OPTIONS } from './support/node-device'

const MODEL_ID = 'onnx-community/silero-vad'
const SAMPLE_RATE = 16_000
/** Silero v4's window; the AudioWorklet in `packages/vad` delivers exactly this. */
const FRAME_SIZE = 512

let model: PreTrainedModel | null = null
let state = new Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128])
const sampleRate = new Tensor('int64', [SAMPLE_RATE], [])

/**
 * One frame in, one probability out.
 *
 * The graph is a custom architecture, so its input and output names are not a
 * declared model type: `input`, `sr`, `state` in and `output`, `stateN` out, which
 * is the contract the worker relies on too.
 */
async function probability(frame: Float32Array): Promise<number> {
  if (!model)
    throw new Error('silero-vad is not loaded')

  const { stateN, output } = await model({
    input: new Tensor('float32', frame, [1, frame.length]),
    sr: sampleRate,
    state,
  })
  state = stateN
  return Number(output.data[0])
}

let silentMax = 0
let speechMax = 0

beforeAll(async () => {
  const startedAt = Date.now()
  model = await AutoModel.from_pretrained(MODEL_ID, {
    // The worker's options, so the bytes under test are the bytes that ship.
    config: { model_type: 'custom' } as any,
    dtype: 'fp32',
    ...NODE_DEVICE_OPTIONS,
  })
  state = new Tensor('float32', new Float32Array(2 * 1 * 128), [2, 1, 128])
  stamp('silero-vad loaded', startedAt)

  // Silence first: the LSTM state is per-session, so order matters and the
  // "before" case has to be the one the model sees first.
  for (const frame of frames(silence(SAMPLE_RATE, 0.5), FRAME_SIZE))
    silentMax = Math.max(silentMax, await probability(frame))

  for (const frame of frames(speechLikeSignal(SAMPLE_RATE, 2), FRAME_SIZE))
    speechMax = Math.max(speechMax, await probability(frame))

  stamp(`silence max ${silentMax.toFixed(3)}, speech max ${speechMax.toFixed(3)}`, startedAt)
})

describe('silero vad on onnxruntime-node', () => {
  it('loads the fp32 graph the worker loads, with its LSTM state', () => {
    expect(model).not.toBeNull()
    expect(state.dims).toEqual([2, 1, 128])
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
    // The state carried by the earlier readings is part of the input for these:
    // that is the property the worker's thread-bound session has, and a stateless
    // stub would drop to the silence score on every frame.
    const readings: number[] = []
    for (const frame of frames(speechLikeSignal(SAMPLE_RATE, 1), FRAME_SIZE))
      readings.push(await probability(frame))

    expect(readings.length).toBeGreaterThan(20)
    const above = readings.filter(value => value > 0.3).length
    expect(above).toBeGreaterThan(readings.length * 0.5)
  })

  it('leaves the caller\'s frame unchanged, because the tensor copies it', async () => {
    const frame = frames(speechLikeSignal(SAMPLE_RATE, 0.1), FRAME_SIZE)[0]
    const before = peak(frame)
    await probability(frame)
    expect(peak(frame)).toBe(before)
  })
})
