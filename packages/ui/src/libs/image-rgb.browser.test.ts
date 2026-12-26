import { describe, expect, it } from 'vitest'

import { quantizeRgbPalette } from './image-rgb'

describe('quantizeRgbPalette', () => {
  it('returns only RGB triples, ordered by frequency, and ignores transparent pixels', () => {
    const pixels = new Uint8ClampedArray([
      255,
      0,
      0,
      255,
      255,
      0,
      0,
      255,
      0,
      0,
      255,
      255,
      0,
      0,
      0,
      0,
    ])

    expect(quantizeRgbPalette(pixels, 2)).toEqual([
      [255, 0, 0],
      [0, 0, 255],
    ])
  })

  it('averages the actual channels inside each coarse bucket', () => {
    const pixels = new Uint8ClampedArray([
      254,
      10,
      5,
      255,
      250,
      12,
      7,
      255,
    ])

    expect(quantizeRgbPalette(pixels)).toEqual([[252, 11, 6]])
  })
})
