/**
 * WAV container for the vendors that answer with raw signed 16-bit PCM.
 *
 * A browser will not play headerless PCM, so a vendor that streams PCM16 has to wrap it
 * before the speech store can hand the response to an `<audio>` element. Kept here rather
 * than in a vendor directory because more than one vendor needs exactly this.
 */

function writeString(dataView: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index++)
    dataView.setUint8(offset + index, value.charCodeAt(index))
}

/**
 * Wraps raw little-endian signed 16-bit PCM samples in a 44-byte-header WAV file.
 */
export function pcm16ToWav(pcmBytes: Uint8Array, sampleRate: number, channel = 1): ArrayBuffer {
  const bitsPerSample = 16
  const byteRate = sampleRate * channel * (bitsPerSample / 8)
  const blockAlign = channel * (bitsPerSample / 8)

  const header = new ArrayBuffer(44)
  const view = new DataView(header)

  writeString(view, 0, 'RIFF')
  view.setUint32(4, 36 + pcmBytes.length, true)
  writeString(view, 8, 'WAVE')

  writeString(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channel, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)

  writeString(view, 36, 'data')
  view.setUint32(40, pcmBytes.length, true)

  const wavBytes = new Uint8Array(44 + pcmBytes.length)
  wavBytes.set(new Uint8Array(header), 0)
  wavBytes.set(pcmBytes, 44)

  return wavBytes.buffer
}

/**
 * Decodes the base64 payload a vendor returns for PCM16 audio into its bytes.
 */
export function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index)
  return bytes
}
