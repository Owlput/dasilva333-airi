/**
 * MOSS TTS (Nano), end to end.
 *
 * The heaviest text-to-speech provider in the repository: 763 MB of ONNX weights
 * that live in OPFS and are driven by a vendored runtime rather than by
 * transformers. It is also the one provider whose request carries scheduling
 * parameters, and one of them matters: `cpuThreads` has to match what the load
 * used, or the runtime drops every session and re-reads the whole model.
 *
 * `Junhao` is the voice preset the published manifest actually contains. The
 * provider's default list (`Trump`, `LJS`) is not in it, so naming one of those
 * is a reliable way to make this provider fail with "Voice preset not found".
 */

import { createMossProvider, MOSS_MODEL_ID, MOSS_PROVIDER_MANIFEST } from '@proj-airi/inference-onnxruntime/moss/client'
import { settle } from '@proj-airi/inference-sdk/consume'
import { DEFAULT_PROVIDER_PROFILE_ID, encodeWav } from '@proj-airi/inference-sdk/provider-contract'
import { beforeAll, describe, expect, it } from 'vitest'

import { preserveWav } from './support/artifacts'
import { decodeWav, peak } from './support/fixtures'
import { expectOk, stamp } from './support/provider'

import './support/runtime'

/** The worker loads with a fixed thread budget; a different value reloads everything. */
const CPU_THREADS = 4

const provider = createMossProvider()

let audio: ReturnType<typeof decodeWav>
let activationDetails: Record<string, unknown> | undefined

beforeAll(async () => {
  const startedAt = Date.now()
  const activation = expectOk(await provider.activate({ profileId: DEFAULT_PROVIDER_PROFILE_ID, model: MOSS_MODEL_ID }), 'activate moss tts')
  activationDetails = activation.details
  stamp(`moss ready: ${JSON.stringify(activation.details)}`, startedAt)

  // The contract answers decoded audio; `encodeWav` is the container a player
  // consumes, and the assertions below decode exactly that.
  const buffer = encodeWav(await settle(provider.invoke({
    text: 'The quick brown fox jumps over the lazy dog.',
    voiceId: 'Junhao',
    cpuThreads: CPU_THREADS,
    attentionBackend: 'sdpa',
    samplingMode: 'fixed',
    voiceCloneMaxTokens: 75,
  }, { profileId: DEFAULT_PROVIDER_PROFILE_ID })))
  audio = decodeWav(buffer)
  stamp(`synthesised ${audio.durationSeconds.toFixed(2)}s at ${audio.sampleRate}Hz`, startedAt)
  await preserveWav('moss', 'fox-sentence', buffer)
}, 1_800_000)

describe('moss tts', () => {
  it('declares itself a converter of text into audio', () => {
    expect(MOSS_PROVIDER_MANIFEST.kind).toBe('convert')
    expect(MOSS_PROVIDER_MANIFEST.writes).toBe('audio')
  })

  it('reports the codec it will produce', () => {
    const codec = activationDetails?.codec as { sample_rate?: number, channels?: number } | null
    // The tokenizer's rate, not the caller's assumption: 48 kHz on the nano model.
    expect(codec?.sample_rate).toBeGreaterThan(16_000)
    expect(audio.sampleRate).toBe(codec?.sample_rate)
  })

  it('returns a mono 16-bit WAV in the codec\'s format', () => {
    expect(audio.channels).toBe(1)
    expect(audio.bitsPerSample).toBe(16)
  })

  it('synthesises audible speech, not a silent buffer', () => {
    expect(audio.durationSeconds).toBeGreaterThan(0.5)
    expect(peak(audio.samples)).toBeGreaterThan(0.01)

    const nonZero = audio.samples.reduce((count, value) => count + (Math.abs(value) > 1e-4
      ? 1
      : 0), 0)
    expect(nonZero).toBeGreaterThan(audio.samples.length * 0.3)
  })

  it('refuses a voice the model does not have, instead of synthesising garbage', async () => {
    const refused = settle(provider.invoke({
      text: 'This voice does not exist.',
      voiceId: 'no-such-voice',
      cpuThreads: CPU_THREADS,
      attentionBackend: 'sdpa',
      samplingMode: 'fixed',
      voiceCloneMaxTokens: 75,
    }, { profileId: DEFAULT_PROVIDER_PROFILE_ID }))

    await expect(refused).rejects.toThrow(/voice|preset/i)
  })
})
