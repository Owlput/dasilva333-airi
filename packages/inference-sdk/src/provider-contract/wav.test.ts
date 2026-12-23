import { describe, expect, it } from 'vitest'

import { encodeWav } from './wav'

describe('encodeWav', () => {
  it('writes a RIFF/WAVE header for the clip it was handed', () => {
    const buffer = encodeWav({
      samples: new Float32Array([0, 0.5, -0.5]),
      sampleRate: 24_000,
      channels: 1,
    })
    const view = new DataView(buffer)
    const ascii = (offset: number, length: number) =>
      Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(offset + i))).join('')

    expect(buffer.byteLength).toBe(44 + 3 * 2)
    expect(ascii(0, 4)).toBe('RIFF')
    expect(ascii(8, 4)).toBe('WAVE')
    expect(ascii(12, 4)).toBe('fmt ')
    expect(ascii(36, 4)).toBe('data')
    // Mono, 16-bit, one channel's worth of block alignment.
    expect(view.getUint16(20, true)).toBe(1)
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(24_000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(6)
  })

  it('clamps to the signed 16-bit range instead of wrapping', () => {
    const buffer = encodeWav({
      samples: new Float32Array([2, -2]),
      sampleRate: 16_000,
      channels: 1,
    })
    const pcm = new Int16Array(buffer, 44)

    expect(Array.from(pcm)).toEqual([0x7FFF, -0x8000])
  })

  it('counts channels in the block alignment, so a stereo clip describes itself', () => {
    const buffer = encodeWav({
      samples: new Float32Array([0, 0, 0, 0]),
      sampleRate: 48_000,
      channels: 2,
    })
    const view = new DataView(buffer)

    expect(view.getUint16(22, true)).toBe(2)
    expect(view.getUint32(28, true)).toBe(48_000 * 2 * 2)
    expect(view.getUint16(32, true)).toBe(2 * 2)
    expect(view.getUint32(40, true)).toBe(8)
  })
})
