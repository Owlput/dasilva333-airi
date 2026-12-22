// PROTOTYPE — a deliberately small, deterministic "transcription model".
//
// This is not speech recognition. It is a tone codec that gives the inference
// task a real audio-in/text-out shape: the model weights stored through the
// storage SDK say how a bit becomes a tone and a byte becomes a character. The
// provider receives only the weights handle and the WAV bytes.

import type { ToneModelWeights } from './tone-asr'

import { encodeWav } from '../../packages/inference-sdk/src/provider-contract/wav'

export const TONE_WEIGHTS_KEY = 'weights'

export function createToneModelWeights(): ToneModelWeights {
  return {
    format: 'tone-asr-v1',
    modelId: 'tone-asr-v1',
    sampleRate: 16000,
    bitMs: 20,
    leadInMs: 200,
    bitsPerChar: 8,
    toneHz: [600, 1200],
  }
}

export interface ToneSpeech {
  wav: Uint8Array<ArrayBuffer>
  samples: Float32Array
  sampleRate: number
  durationMs: number
}

export function createToneSpeech(text: string, weights: ToneModelWeights = createToneModelWeights()): ToneSpeech {
  const sampleRate = weights.sampleRate
  const bitSamples = Math.round(sampleRate * weights.bitMs / 1000)
  const leadSamples = Math.round(sampleRate * weights.leadInMs / 1000)
  const samples = new Float32Array(leadSamples + text.length * weights.bitsPerChar * bitSamples)

  let offset = leadSamples
  for (let character = 0; character < text.length; character++) {
    const code = text.charCodeAt(character)
    if (code > 127)
      throw new Error('The tone probe only carries ASCII text.')

    for (let bit = 0; bit < weights.bitsPerChar; bit++) {
      const frequency = weights.toneHz[(code >> bit) & 1]
      for (let sample = 0; sample < bitSamples; sample++) {
        const seconds = sample / sampleRate
        samples[offset++] = 0.6 * Math.sin(2 * Math.PI * frequency * seconds)
      }
    }
  }

  return {
    wav: new Uint8Array(encodeWav({ samples, sampleRate, channels: 1 })),
    samples,
    sampleRate,
    durationMs: samples.length / sampleRate * 1000,
  }
}

interface ParsedPcmWav {
  samples: Float32Array
  sampleRate: number
  channels: number
  bitsPerSample: number
}

function ascii(view: DataView, offset: number, length: number): string {
  let result = ''
  for (let index = 0; index < length; index++)
    result += String.fromCharCode(view.getUint8(offset + index))
  return result
}

function parsePcm16Wav(wav: Uint8Array): ParsedPcmWav {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  if (wav.byteLength < 44 || ascii(view, 0, 4) !== 'RIFF' || ascii(view, 8, 4) !== 'WAVE')
    throw new Error('Audio is not a RIFF/WAVE file.')

  let format: { channels: number, sampleRate: number, bitsPerSample: number } | undefined
  let dataOffset = -1
  let dataLength = 0
  let offset = 12

  while (offset + 8 <= wav.byteLength) {
    const id = ascii(view, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8

    if (id === 'fmt ' && size >= 16) {
      const audioFormat = view.getUint16(body, true)
      if (audioFormat !== 1)
        throw new Error('Audio must be uncompressed PCM.')
      format = {
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    }
    else if (id === 'data') {
      dataOffset = body
      dataLength = size
      break
    }

    offset = body + size + (size & 1)
  }

  if (!format || dataOffset < 0)
    throw new Error('Audio has no PCM format or data chunk.')
  if (format.channels !== 1 || format.bitsPerSample !== 16)
    throw new Error('The tone probe expects mono 16-bit PCM.')
  if (format.sampleRate !== 16000)
    throw new Error('The tone probe expects a 16 kHz sample rate.')

  const length = Math.floor(dataLength / 2)
  const samples = new Float32Array(length)
  for (let index = 0; index < length; index++)
    samples[index] = view.getInt16(dataOffset + index * 2, true) / 32768

  return { ...format, samples }
}

function magnitude(samples: Float32Array, start: number, length: number, frequency: number, sampleRate: number): number {
  let real = 0
  let imaginary = 0
  for (let index = 0; index < length; index++) {
    const angle = 2 * Math.PI * frequency * index / sampleRate
    real += samples[start + index] * Math.cos(angle)
    imaginary += samples[start + index] * Math.sin(angle)
  }
  return Math.hypot(real, imaginary)
}

export function decodeToneSpeech(wav: Uint8Array, weights: ToneModelWeights): string {
  if (weights.format !== 'tone-asr-v1')
    throw new Error(`Unsupported tone model: ${weights.format}`)

  const parsed = parsePcm16Wav(wav)
  if (parsed.sampleRate !== weights.sampleRate)
    throw new Error('The stored weights and the audio disagree about sample rate.')

  const bitSamples = Math.round(weights.sampleRate * weights.bitMs / 1000)
  const leadSamples = Math.round(weights.sampleRate * weights.leadInMs / 1000)
  if (leadSamples >= parsed.samples.length)
    throw new Error('Audio is shorter than the model lead-in.')

  const bits = Math.floor((parsed.samples.length - leadSamples) / bitSamples)
  const characters = Math.floor(bits / weights.bitsPerChar)
  let text = ''

  for (let character = 0; character < characters; character++) {
    let code = 0
    for (let bit = 0; bit < weights.bitsPerChar; bit++) {
      const start = leadSamples + (character * weights.bitsPerChar + bit) * bitSamples
      const zero = magnitude(parsed.samples, start, bitSamples, weights.toneHz[0], parsed.sampleRate)
      const one = magnitude(parsed.samples, start, bitSamples, weights.toneHz[1], parsed.sampleRate)
      if (Math.max(zero, one) < 0.01)
        throw new Error('Audio has no measurable tone for a bit.')
      if (one > zero)
        code |= 1 << bit
    }

    if (code < 32 || code > 126)
      throw new Error('Audio decoded to a character outside the probe alphabet.')
    text += String.fromCharCode(code)
  }

  return text
}
