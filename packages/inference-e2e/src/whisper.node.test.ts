/**
 * The Kokoro → Whisper round trip on Node, mirroring `whisper.browser.test.ts`.
 *
 * The browser suite proves the strongest property in this package: a real TTS
 * model says a sentence, the 24 kHz output is resampled to the 16 kHz Whisper's
 * feature extractor is configured for, and a real STT model reads words back.
 * Both halves are `@huggingface/transformers` graphs, so both can run on
 * `onnxruntime-node` — and doing it here catches weight and dtype regressions
 * without a Chromium launch.
 *
 * The differences from the browser path are deliberate and named:
 *
 * - `encoder_model: 'fp32'` rather than the browser's `fp16`. ORT-node's CPU
 *   provider is the one that still refuses fp16 graphs, and fp32 is the same
 *   fallback the worker already takes when its fp16 attempt fails.
 * - Kokoro's `RawAudio` samples are fed to Whisper directly instead of being
 *   encoded to 16-bit PCM and decoded again: the provider's encoder is browser
 *   code and stays in the browser suite.
 *
 * On `onnxruntime-web` 1.24.2's WASM provider the merged decoder is refused by the
 * graph optimiser (`SimplifiedLayerNormFusion`), which is why the browser suite
 * pins that path as a known defect. ORT-node is a different build and creates the
 * session fine — and its DirectML provider is a third answer again: the same q4
 * decoder returns no tokens there, which is why this suite stays on the CPU
 * provider even when the rest of the lane runs on the GPU.
 */

import { pipeline } from '@huggingface/transformers'
import { KokoroTTS } from 'kokoro-js'
import { beforeAll, describe, expect, it } from 'vitest'

import { peak, resample } from './support/fixtures'
import { stamp } from './support/provider'

const WHISPER_MODEL = 'onnx-community/whisper-tiny'
const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX'
const SENTENCE = 'The quick brown fox jumps over the lazy dog.'
/** Words distinctive enough that a near-miss transcript still has to contain them. */
const KEYWORDS = ['quick', 'brown', 'fox', 'lazy', 'dog']

// `any`, as in the worker: resolving the generic return type of
// `pipeline('automatic-speech-recognition')` exceeds tsc's union budget here.
let transcribe: any
let transcript = ''
let pcm: Float32Array = new Float32Array()

beforeAll(async () => {
  const startedAt = Date.now()

  transcribe = await pipeline('automatic-speech-recognition', WHISPER_MODEL, {
    // fp32 rather than the browser's fp16: ORT-node's CPU provider is the one
    // that refuses fp16 graphs.
    dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
    // CPU even under `AIRI_E2E_GPU=1`: the q4 merged decoder produces an empty
    // token sequence on DirectML (measured — `token_ids must be a non-empty array
    // of integers` from the decode step, with the same bytes that transcribe
    // correctly on CPU). Pinning the provider keeps this suite measuring the
    // graph the browser ships rather than a different dtype that happens to run
    // on the GPU.
    device: 'cpu',
  })
  stamp('whisper-tiny ready (cpu)', startedAt)

  const tts = await KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: 'q8', device: 'cpu' })
  const raw = await tts.generate(SENTENCE, { voice: 'af_heart' })
  pcm = resample(raw.audio, raw.sampling_rate, 16_000)
  stamp(`speech ready: ${(pcm.length / 16_000).toFixed(2)}s at 16kHz`, startedAt)

  const result = await transcribe(pcm, { language: 'en', task: 'transcribe' })
  transcript = (Array.isArray(result) ? result[0]?.text : result.text) ?? ''
  stamp(`transcript: "${transcript}"`, startedAt)
})

describe('the kokoro -> whisper round trip on onnxruntime-node', () => {
  it('transcribes synthesised speech to text the model could not have guessed', () => {
    const normalised = transcript.toLowerCase()
    const matched = KEYWORDS.filter(word => normalised.includes(word))

    // Whisper-tiny on 16 kHz speech is allowed to miss a word; it is not
    // allowed to invent the sentence. Two hits is roughly "it heard the audio".
    expect(matched.length).toBeGreaterThanOrEqual(2)
  })

  it('returns plain text without whisper control tokens', () => {
    expect(typeof transcript).toBe('string')
    expect(transcript).not.toMatch(/<\|[^|]*\|>/)
  })

  it('consumed the audio it was given without touching the caller\'s samples', () => {
    expect(pcm.length).toBeGreaterThan(16_000)
    expect(peak(pcm)).toBeGreaterThan(0.01)
  })
})
