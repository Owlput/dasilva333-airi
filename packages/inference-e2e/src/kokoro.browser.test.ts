/**
 * Kokoro TTS, end to end.
 *
 * The provider's promise is one artifact built from many streamed pieces, so the
 * assertions are about the artifact as a whole: a WAV, mono, at the model's own
 * rate, with a duration that matches the text and a body that is not silence. A
 * stub that returns a valid header with zeros passes the first three and fails
 * the fourth.
 *
 * `q8` is requested rather than the default: the default is fp32 on WebGPU (325
 * MB), and the quantised WASM weights are the same 92 MB file in every browser,
 * so they keep this suite identical between a CPU run and a GPU one.
 */

import type { KokoroProvider } from '@proj-airi/inference-kokoro'

import { getKokoroProvider, KOKORO_PROVIDER_MANIFEST } from '@proj-airi/inference-kokoro'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav } from '@proj-airi/inference-sdk/provider-contract'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveWav } from './support/artifacts'
import { decodeWav, peak } from './support/fixtures'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

/** Kokoro synthesises at 24 kHz; the WAV header has to say so. */
const KOKORO_SAMPLE_RATE = 24_000

let provider: KokoroProvider
let audio: ReturnType<typeof decodeWav>
let shortAudio: ReturnType<typeof decodeWav>

beforeAll(async () => {
  provider = await getKokoroProvider()
  const startedAt = Date.now()
  const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: 'q8' }), 'activate kokoro q8')
  stamp(`kokoro ready: ${JSON.stringify(activation.details)}`, startedAt)

  // The contract answers decoded audio, and the WAV is the SDK's container around
  // it — the same call a player makes, and what the assertions below decode.
  const buffer = encodeWav(await settle(provider.invoke({
    text: 'Hello from the end-to-end test suite.',
    voice: 'af_heart',
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))
  audio = decodeWav(buffer)
  stamp(`synthesised ${audio.durationSeconds.toFixed(2)}s at ${audio.sampleRate}Hz`, startedAt)
  await preserveWav('kokoro', 'hello-sentence', buffer)

  const short = encodeWav(await settle(provider.invoke({ text: 'Hi.', voice: 'af_heart' }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))
  shortAudio = decodeWav(short)
})

describe('kokoro', () => {
  it('declares itself a converter of text into audio', () => {
    expect(KOKORO_PROVIDER_MANIFEST.kind).toBe('convert')
    expect(KOKORO_PROVIDER_MANIFEST.reads).toContain('text')
    expect(KOKORO_PROVIDER_MANIFEST.writes).toBe('audio')
  })

  it('returns a mono 16-bit WAV at the model\'s sample rate', () => {
    expect(audio.channels).toBe(1)
    expect(audio.bitsPerSample).toBe(16)
    expect(audio.sampleRate).toBe(KOKORO_SAMPLE_RATE)
  })

  it('synthesises roughly the time the sentence takes to say', () => {
    // Speech runs at 2-4 words per second; six words cannot be a tenth of a
    // second, and a provider that returned one frame would fail here.
    expect(audio.durationSeconds).toBeGreaterThan(1)
    expect(audio.durationSeconds).toBeLessThan(12)
  })

  it('produces audio, not a silent buffer', () => {
    expect(peak(audio.samples)).toBeGreaterThan(0.02)

    // A body of exactly zero would also pass a "sample count" check; this looks
    // at the samples themselves.
    const nonZero = audio.samples.reduce((count, value) => count + (Math.abs(value) > 1e-4
      ? 1
      : 0), 0)
    expect(nonZero).toBeGreaterThan(audio.samples.length * 0.5)
  })

  it('makes the clip longer for a longer sentence', () => {
    expect(shortAudio.durationSeconds).toBeLessThan(audio.durationSeconds)
    expect(shortAudio.sampleRate).toBe(KOKORO_SAMPLE_RATE)
  })

  it('reports the loaded model and its device', () => {
    expect(provider.loaded?.quantization).toBe('q8')
    expect(['webgpu', 'wasm']).toContain(provider.loaded?.device)
    expect(provider.state).toBe('ready')
  })
})
