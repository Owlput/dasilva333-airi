/**
 * Synthetic inputs for the provider suites.
 *
 * Everything here is generated inside the page instead of checked in as a binary
 * fixture: an audio clip or a PNG in the repository goes stale, nobody can read
 * it in a diff, and the interesting property of a fixture is usually a shape
 * (16 kHz mono, 512-sample frames, a subject against a background) rather than
 * the bytes themselves.
 */

/** A WAV file as the providers return it, read back into numbers. */
export interface DecodedWav {
  channels: number
  sampleRate: number
  bitsPerSample: number
  durationSeconds: number
  /** Channel 0, normalised to -1..1. */
  samples: Float32Array
}

/**
 * Parse the PCM WAV every audio provider in this repo returns.
 *
 * Deliberately strict: it fails on anything that is not 16-bit PCM, because that
 * is the shape the providers promise and a lenient parser would hide a regression
 * in `encodeWav`.
 */
export function decodeWav(buffer: ArrayBuffer): DecodedWav {
  const view = new DataView(buffer)
  const tag = (offset: number) => String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  )

  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new Error('not a RIFF/WAVE file')

  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = -1
  let dataLength = 0

  // Walk the chunks rather than assuming the canonical 44-byte layout: `fmt `
  // is not required to be the first chunk, and metadata chunks are legal.
  let offset = 12
  while (offset + 8 <= view.byteLength) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    if (id === 'fmt ') {
      channels = view.getUint16(offset + 10, true)
      sampleRate = view.getUint32(offset + 12, true)
      bitsPerSample = view.getUint16(offset + 22, true)
    }
    else if (id === 'data') {
      dataOffset = offset + 8
      dataLength = size
      break
    }
    offset += 8 + size + (size % 2)
  }

  if (dataOffset < 0)
    throw new Error('WAV has no data chunk')
  if (bitsPerSample !== 16)
    throw new Error(`expected 16-bit PCM, got ${bitsPerSample}`)
  if (channels < 1)
    throw new Error('WAV has no channels')

  const frames = Math.floor(dataLength / (2 * channels))
  const samples = new Float32Array(frames)
  for (let frame = 0; frame < frames; frame++)
    samples[frame] = view.getInt16(dataOffset + frame * channels * 2, true) / 32768

  return {
    channels,
    sampleRate,
    bitsPerSample,
    durationSeconds: frames / sampleRate,
    samples,
  }
}

/** Peak absolute amplitude, which is how a suite says "this is not silence". */
export function peak(samples: Float32Array): number {
  let max = 0
  for (const value of samples)
    max = Math.max(max, Math.abs(value))
  return max
}

/**
 * Resample by linear interpolation.
 *
 * Good enough for feeding one provider's output to another: the test is asking
 * whether speech survives the round trip, not whether the resampler is
 * studio-grade.
 */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to)
    return samples
  const ratio = from / to
  const length = Math.floor(samples.length / ratio)
  const output = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const position = i * ratio
    const left = Math.floor(position)
    const right = Math.min(left + 1, samples.length - 1)
    const mix = position - left
    output[i] = samples[left] * (1 - mix) + samples[right] * mix
  }
  return output
}

/**
 * A voiced, speech-like signal.
 *
 * A pure sine is the wrong probe for a speech detector: Silero is trained on
 * voiced speech and scores a 440 Hz tone as uncertain. A harmonic stack with a
 * moving pitch and an amplitude envelope around 4 Hz (the syllable rate) lands
 * where real speech does, so a "speech scores higher than silence" assertion
 * measures the model instead of the fixture.
 */
export function speechLikeSignal(sampleRate: number, seconds: number): Float32Array {
  const length = Math.floor(sampleRate * seconds)
  const output = new Float32Array(length)
  let phase = 0

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate
    // Pitch drifts between 110 Hz and 160 Hz, as a speaker's does.
    const f0 = 110 + 25 * Math.sin(2 * Math.PI * 0.7 * t)
    phase += (2 * Math.PI * f0) / sampleRate

    let sample = 0
    for (let harmonic = 1; harmonic <= 8; harmonic++)
      sample += Math.sin(phase * harmonic) / harmonic

    // Syllables: an envelope at ~4 Hz with a floor, so there are no silent gaps.
    const envelope = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t)
    output[i] = 0.22 * sample * envelope
  }

  return output
}

/** Digital silence, at the length the caller needs. */
export function silence(sampleRate: number, seconds: number): Float32Array {
  return new Float32Array(Math.floor(sampleRate * seconds))
}

/** Slice a signal into fixed frames, which is how the VAD provider is driven. */
export function frames(signal: Float32Array, size: number): Float32Array[] {
  const output: Float32Array[] = []
  for (let offset = 0; offset + size <= signal.length; offset += size)
    output.push(signal.slice(offset, offset + size))
  return output
}

/** A canvas with a coloured background and a solid subject in the middle. */
export function subjectCanvas(width = 256, height = 256): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#3f6fa8'
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#f2c8a0'
  context.beginPath()
  context.arc(width / 2, height / 2, Math.min(width, height) / 3, 0, Math.PI * 2)
  context.fill()
  return canvas
}

/**
 * A frame with large readable text on it.
 *
 * The attention guard only promotes a frame it can read an error out of, so the
 * text has to be big enough for OCR at 1280x800 — a 12 px label is not a probe,
 * it is a coin flip.
 */
export function textCanvas(lines: string[], width = 1280, height = 800): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#101010'
  context.font = 'bold 64px monospace'
  lines.forEach((line, index) => context.fillText(line, 60, 200 + index * 90))
  return canvas
}

/** The `ImageData` a provider that takes pixels wants. */
export function toImageData(canvas: HTMLCanvasElement): ImageData {
  const context = canvas.getContext('2d')!
  return context.getImageData(0, 0, canvas.width, canvas.height)
}

/** PNG bytes, for the attention guard's byte-oriented input. */
export async function toPngBytes(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob)
    throw new Error('canvas.toBlob returned null')
  return blob.arrayBuffer()
}
