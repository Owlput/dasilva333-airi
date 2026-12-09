/**
 * Kokoro TTS on Node's execution provider, with the same `q8` weights the
 * browser suite uses.
 *
 * The browser suite drives `getKokoroProvider()` — a worker, a streamed chunk
 * protocol, an encoder that writes 16-bit PCM into a WAV — and asserts on the
 * artifact a caller receives. This suite measures the model half of that promise:
 * `kokoro-js` on `onnxruntime-node`, the same 92 MB quantised graph, synthesising
 * the same sentence and the same word, so a regression in the weights, the voice
 * embeddings or the output rate is caught in seconds.
 *
 * What it deliberately does not assert is the WAV framing: `RawAudio.toWav()`
 * writes 32-bit float while the provider's encoder writes 16-bit PCM, so the bytes
 * are a different encoder's, and the framing stays in the browser suite. The
 * samples and the rate are the model's and are asserted here.
 */

import { KokoroTTS } from 'kokoro-js'
import { beforeAll, describe, expect, it } from 'vitest'

import { peak } from './support/fixtures'
import { stamp } from './support/provider'

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'
/** Kokoro synthesises at 24 kHz; the provider's encoder has to keep it. */
const KOKORO_SAMPLE_RATE = 24_000

interface Clip {
  samples: Float32Array
  sampleRate: number
}

let tts: KokoroTTS
let audio: Clip
let shortAudio: Clip

function durationOf(clip: Clip): number {
  return clip.samples.length / clip.sampleRate
}

async function synthesise(text: string): Promise<Clip> {
  const raw = await tts.generate(text, { voice: 'af_heart' })
  return { samples: raw.audio, sampleRate: raw.sampling_rate }
}

beforeAll(async () => {
  const startedAt = Date.now()
  // `q8` is the same quantisation the browser suite requests, so both modes run
  // the same bytes. CPU rather than DirectML even under `AIRI_E2E_GPU=1`:
  // `kokoro-js` exposes no `session_options`, so it cannot name the dedicated
  // adapter, and DirectML's default adapter on a hybrid machine is the integrated
  // one (see `src/support/node-device.ts`). An 82M model gains nothing there.
  tts = await KokoroTTS.from_pretrained(MODEL_ID, { dtype: 'q8', device: 'cpu' })
  stamp('kokoro q8 ready', startedAt)

  audio = await synthesise('Hello from the end-to-end test suite.')
  stamp(`synthesised ${durationOf(audio).toFixed(2)}s at ${audio.sampleRate}Hz`, startedAt)

  shortAudio = await synthesise('Hi.')
})

describe('kokoro on onnxruntime-node', () => {
  it('emits samples at the model\'s own rate', () => {
    expect(audio.sampleRate).toBe(KOKORO_SAMPLE_RATE)
    expect(audio.samples.length).toBeGreaterThan(0)
  })

  it('synthesises roughly the time the sentence takes to say', () => {
    // Speech runs at 2-4 words per second; six words cannot be a tenth of a
    // second, and a model that returned one frame would fail here.
    expect(durationOf(audio)).toBeGreaterThan(1)
    expect(durationOf(audio)).toBeLessThan(12)
  })

  it('produces audio, not a silent buffer', () => {
    expect(peak(audio.samples)).toBeGreaterThan(0.02)

    const nonZero = audio.samples.reduce((count, value) => count + (Math.abs(value) > 1e-4 ? 1 : 0), 0)
    expect(nonZero).toBeGreaterThan(audio.samples.length * 0.5)
  })

  it('makes the clip longer for a longer sentence', () => {
    expect(durationOf(shortAudio)).toBeLessThan(durationOf(audio))
    expect(shortAudio.sampleRate).toBe(KOKORO_SAMPLE_RATE)
  })

  it('ships the voice catalog the provider selects from', () => {
    expect(Object.keys(tts.voices)).toContain('af_heart')
  })
})
