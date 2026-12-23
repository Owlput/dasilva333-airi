/**
 * The pure half of the authoring maths (`live2d/geometry`).
 *
 * Small on purpose: these three functions are the only part of L-HACK that can be wrong without a GPU to show it, so they
 * are the only part with a suite that runs in Node. The assertions pin the cases a live model actually produces: a UV
 * array with a degenerate box (which must not be offered as a region), a part that is its own parent, and a drawable
 * whose flags set both blend bits.
 *
 * The boxes are compared with `toBeCloseTo` rather than `toEqual` because the source is a `Float32Array`: `0.1` is not
 * `0.1` there, and a test that insisted on the decimal value would be asserting the float32 representation instead of the
 * extent.
 */
import type { Live2DUvRect } from './geometry'

import { describe, expect, it } from 'vitest'

import { blendOf, FLAG_INVERTED_MASK, subtreeOf, uvBounds } from './geometry'

/** Compare a box field by field, so a wrong field names itself instead of printing one object twice. */
function expectRect(actual: Live2DUvRect | undefined, expected: Live2DUvRect): void {
  expect(actual).toBeDefined()
  expect(actual!.x).toBeCloseTo(expected.x, 5)
  expect(actual!.y).toBeCloseTo(expected.y, 5)
  expect(actual!.width).toBeCloseTo(expected.width, 5)
  expect(actual!.height).toBeCloseTo(expected.height, 5)
}

describe('live2d geometry', () => {
  describe('uvBounds', () => {
    it('takes the extent of every vertex, not the first pair', () => {
      // A quad: (0.1,0.2) (0.4,0.2) (0.4,0.6) (0.1,0.6).
      const uvs = new Float32Array([0.1, 0.2, 0.4, 0.2, 0.4, 0.6, 0.1, 0.6])
      expectRect(uvBounds(uvs), {
        x: 0.1,
        y: 0.2,
        width: 0.3,
        height: 0.4,
      })
    })

    it('refuses a zero-area box, which names no pixels to repaint', () => {
      expect(uvBounds(new Float32Array([0.5, 0.5, 0.5, 0.5]))).toBeUndefined()
    })

    it('refuses an absent or too-short array', () => {
      expect(uvBounds(undefined)).toBeUndefined()
      expect(uvBounds(new Float32Array([]))).toBeUndefined()
      expect(uvBounds(new Float32Array([0.1]))).toBeUndefined()
    })

    it('skips a pair that is not finite rather than poisoning the box', () => {
      const uvs = new Float32Array([Number.NaN, 0.1, 0.2, 0.3, 0.8, 0.9])
      expectRect(uvBounds(uvs), {
        x: 0.2,
        y: 0.3,
        width: 0.6,
        height: 0.6,
      })
    })
  })

  describe('blendOf', () => {
    it('reads the two blend bits the way the renderer does', () => {
      expect(blendOf(0)).toBe('normal')
      expect(blendOf(1 << 0)).toBe('additive')
      expect(blendOf(1 << 1)).toBe('multiplicative')
      // Both bits is not a state the core sets; additive wins, which is the core's own precedence.
      expect(blendOf((1 << 0) | (1 << 1))).toBe('additive')
    })

    it('ignores the flag bits that are not about blending', () => {
      expect(blendOf(FLAG_INVERTED_MASK)).toBe('normal')
    })
  })

  describe('subtreeOf', () => {
    it('collects a part and everything nested inside it', () => {
      // 0: root, 1: child of 0, 2: child of 1, 3: unrelated root.
      const parents = new Int32Array([-1, 0, 1, -1])
      expect(subtreeOf(0, parents).sort()).toEqual([0, 1, 2])
      expect(subtreeOf(1, parents).sort()).toEqual([1, 2])
      expect(subtreeOf(3, parents)).toEqual([3])
    })

    it('stops at a part that is its own parent instead of looping', () => {
      const parents = new Int32Array([0, 1])
      expect(subtreeOf(0, parents)).toEqual([0])
    })

    it('refuses an index the model does not declare', () => {
      expect(subtreeOf(4, new Int32Array([-1, 0]))).toEqual([])
      expect(subtreeOf(-1, new Int32Array([-1, 0]))).toEqual([])
    })
  })
})
