/**
 * Pocket TTS, end to end.
 *
 * A small (150 MB) ONNX text-to-speech provider whose second input is the voice:
 * it synthesises with a reference waveform rather than a named preset, which is
 * the path this suite exercises because the named presets live behind a gated
 * Hugging Face repo.
 *
 * The model lives in OPFS (`pocket-tts-browser-model-store`), so this is also the
 * suite that proves the browser can give a provider persistent storage inside a
 * worker —and the one that fails first when that storage is refused.
 */

import {
  createPocketTtsProvider,
  POCKET_TTS_DEFAULT_MODEL,
  POCKET_TTS_PROVIDER_MANIFEST,
} from '@proj-airi/inference-onnxruntime/pocket-tts/client'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav } from '@proj-airi/inference-sdk/provider-contract'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveWav } from './support/artifacts'
import { decodeWav, peak, speechLikeSignal } from './support/fixtures'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

const provider = createPocketTtsProvider()

/** The reference voice: one second of voiced signal, which is all the encoder needs. */
const REFERENCE_RATE = 24_000

let audio: ReturnType<typeof decodeWav>
let activationDetails: Record<string, unknown> | undefined

beforeAll(async () => {
  const startedAt = Date.now()
  const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: POCKET_TTS_DEFAULT_MODEL }), 'activate pocket tts')
  activationDetails = activation.details
  stamp(`pocket tts ready: ${JSON.stringify(activation.details)}`, startedAt)

  // The contract answers decoded audio, `encodeWav` the container a player wants;
  // the assertions below decode exactly that.
  const buffer = encodeWav(await settle(provider.invoke({
    text: 'The quick brown fox jumps over the lazy dog.',
    voiceId: 'e2e-reference',
    promptAudioWaveform: speechLikeSignal(REFERENCE_RATE, 1),
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))
  audio = decodeWav(buffer)
  stamp(`synthesised ${audio.durationSeconds.toFixed(2)}s at ${audio.sampleRate}Hz`, startedAt)
  await preserveWav('pocket-tts', 'fox-sentence', buffer)
}, 1_800_000)

describe('pocket tts', () => {
  it('declares itself a converter of text into audio', () => {
    expect(POCKET_TTS_PROVIDER_MANIFEST.kind).toBe('convert')
    expect(POCKET_TTS_PROVIDER_MANIFEST.writes).toBe('audio')
  })

  it('reports the codec it will produce', () => {
    // 24 kHz mono, reported by activation rather than assumed by the caller.
    const codec = activationDetails?.codec as { sample_rate?: number, channels?: number } | null
    expect(codec?.sample_rate).toBe(REFERENCE_RATE)
    expect(codec?.channels).toBe(1)
  })

  it('returns a mono 16-bit WAV at the codec rate', () => {
    expect(audio.channels).toBe(1)
    expect(audio.bitsPerSample).toBe(16)
    expect(audio.sampleRate).toBe(REFERENCE_RATE)
  })

  it('synthesises audible speech, not a silent buffer', () => {
    expect(audio.durationSeconds).toBeGreaterThan(0.5)
    expect(peak(audio.samples)).toBeGreaterThan(0.01)

    const nonZero = audio.samples.reduce((count, value) => count + (Math.abs(value) > 1e-4
      ? 1
      : 0), 0)
    expect(nonZero).toBeGreaterThan(audio.samples.length * 0.3)
  })

  it('finishes in a resident state that a second call can reuse', async () => {
    const second = encodeWav(await settle(provider.invoke({
      text: 'A second sentence.',
      voiceId: 'e2e-reference',
      promptAudioWaveform: speechLikeSignal(REFERENCE_RATE, 1),
    }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))

    expect(decodeWav(second).durationSeconds).toBeGreaterThan(0.2)
  })
})
