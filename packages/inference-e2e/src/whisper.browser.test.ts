/**
 * Whisper STT, end to end.
 *
 * The assertion is a round trip: Kokoro says a sentence, the audio is resampled
 * from 24 kHz to the 16 kHz the Whisper feature extractor is configured for, and
 * Whisper reads it back. Words from the prompt surviving the round trip is only
 * possible if *both* models really ran.
 *
 * It runs on WebGPU and not on WASM, and that difference is the point. On
 * `onnxruntime-web` 1.24.2's WASM execution provider the merged decoder is
 * refused by the graph optimiser:
 *
 *   Can't create a session. ERROR_CODE: 1 ... Attempting to get index by a name
 *   which does not exist: InsertedPrecisionFreeCast_/layer_norm/Constant_output_0
 *   for node: /layers.0/self_attn_layer_norm/Mul/SimplifiedLayerNormFusion/
 *
 * The cached bytes are the official ones (86,713,702 for whisper-tiny's
 * `decoder_model_merged_q4.onnx`), so this is neither a download nor a cache
 * problem; the same file creates a session on the WebGPU provider.
 * `plugins/inference-onnxruntime/src/laya/worker.ts` already works around this
 * fusion bug by pinning `graphOptimizationLevel: 'basic'`, which the Whisper
 * worker cannot do because it builds its sessions through transformers.js.
 *
 * So a CPU run pins the defect with `it.fails` (it starts failing as soon as the
 * session is created, which is the signal to delete the pin), and a GPU run does
 * the round trip.
 */

import { getKokoroProvider } from '@proj-airi/inference-kokoro'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav } from '@proj-airi/inference-sdk/provider-contract'
import { getWhisperProvider } from '@proj-airi/inference-transformers/whisper/client'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveText, preserveWav } from './support/artifacts'
import { decodeWav, peak, resample } from './support/fixtures'
import { gpuFacts } from './support/gpu'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

const SENTENCE = 'The quick brown fox jumps over the lazy dog.'
/** Words distinctive enough that a near-miss transcript still has to contain them. */
const KEYWORDS = ['quick', 'brown', 'fox', 'lazy', 'dog']

const gpu = gpuFacts()

if (!gpu.available) {
  // No adapter: the WASM execution provider is the only option, and it refuses
  // this graph. Pinned so the fix (or an ORT upgrade) announces itself.
  describe('whisper on the wasm execution provider', () => {
    it.fails('creates a session for the merged decoder', async () => {
      const provider = await getWhisperProvider()
      expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'onnx-community/whisper-tiny' }), 'activate whisper-tiny')
    })
  })
}
else {
  describe('the kokoro -> whisper round trip', () => {
    let whisper: Awaited<ReturnType<typeof getWhisperProvider>>
    let kokoro: Awaited<ReturnType<typeof getKokoroProvider>>
    let transcript = ''
    let pcm: Float32Array

    beforeAll(async () => {
      const startedAt = Date.now()

      whisper = await getWhisperProvider()
      const whisperActivation = expectOk(
        await whisper.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'onnx-community/whisper-tiny' }),
        'activate whisper-tiny',
      )

      kokoro = await getKokoroProvider()
      const kokoroActivation = expectOk(await kokoro.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q8' }), 'activate kokoro')
      const speechBuffer = encodeWav(await settle(kokoro.invoke({ text: SENTENCE, voice: 'af_heart' }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))
      const speech = decodeWav(speechBuffer)
      pcm = resample(speech.samples, speech.sampleRate, 16_000)
      stamp(`speech ready: ${speech.durationSeconds.toFixed(2)}s at ${speech.sampleRate}Hz -> ${pcm.length} samples at 16kHz`, startedAt)
      // Both halves of the round trip, preserved: what Whisper was played, and what
      // it heard.
      await preserveWav('whisper', 'spoken-sentence', speechBuffer)

      transcript = await settle(whisper.invoke({ audioFloat32: pcm, language: 'en' }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))
      stamp(`whisper on ${JSON.stringify(whisperActivation.details)}, kokoro on ${JSON.stringify(kokoroActivation.details)}, transcript: "${transcript}"`, startedAt)
      await preserveText('whisper', 'transcript', `expected: ${SENTENCE}\nheard:    ${transcript}`)
    })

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

    it('consumed the audio it was given without detaching the caller\'s buffer', () => {
      expect(pcm.length).toBeGreaterThan(16_000)
      expect(peak(pcm)).toBeGreaterThan(0.01)
    })

    it('leaves both providers resident and ready', () => {
      expect(whisper.state).toBe('ready')
      expect(kokoro.state).toBe('ready')
    })
  })
}
