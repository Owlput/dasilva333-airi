/**
 * Encode decoded audio as a 16-bit PCM WAV container.
 *
 * The audio artifact is samples (`AudioClip`), because that is what every TTS
 * worker already produces; a WAV is what a player or a media element wants, and
 * the 44-byte header is the same wherever it is written. Kokoro, MOSS and Pocket
 * TTS each carried their own copy of this before the audio providers answered
 * `invoke` — now the artifact is the clip and the container is encoded once, by
 * whoever is about to play it.
 */

import type { AudioClip } from './artifacts'

/**
 * @param clip - Interleaved samples in [-1, 1] with their rate and channel count.
 * @returns A RIFF/WAVE buffer: mono or interleaved 16-bit little-endian PCM.
 */
export function encodeWav(clip: AudioClip): ArrayBuffer {
  const { samples, sampleRate, channels } = clip
  const bitsPerSample = 16
  const bytesPerSample = bitsPerSample / 8
  const dataLength = samples.length * bytesPerSample
  const headerLength = 44
  const buffer = new ArrayBuffer(headerLength + dataLength)
  const view = new DataView(buffer)

  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  writeString(view, 8, 'WAVE')

  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * bytesPerSample, true)
  view.setUint16(32, channels * bytesPerSample, true)
  view.setUint16(34, bitsPerSample, true)

  writeString(view, 36, 'data')
  view.setUint32(40, dataLength, true)

  // Float32 → signed 16-bit, clamped: the symmetric negative peak is why the
  // two scales differ instead of both using 0x7FFF.
  const output = new Int16Array(buffer, headerLength)
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]))
    output[i] = sample < 0
      ? sample * 0x8000
      : sample * 0x7FFF
  }

  return buffer
}

function writeString(view: DataView, offset: number, value: string): void {
  for (let i = 0; i < value.length; i++)
    view.setUint8(offset + i, value.charCodeAt(i))
}
