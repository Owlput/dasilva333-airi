/**
 * The shadow colour maths, pinned.
 *
 * A hue that wraps or a channel that overflows is invisible in a screenshot and obvious in a test: the shadow is 20 %
 * alpha over a transparent stage, so "slightly the wrong red" is not a report anyone files. These cases pin the
 * conversion itself and the two mode points the driver chooses between.
 */
import { describe, expect, it } from 'vitest'

import { hslToColor, shadowColor } from './theme-shadow'

describe('live2d shadow colour', () => {
  it('converts the primaries', () => {
    expect(hslToColor(0, 1, 0.5)).toBe(0xFF0000)
    expect(hslToColor(120, 1, 0.5)).toBe(0x00FF00)
    expect(hslToColor(240, 1, 0.5)).toBe(0x0000FF)
  })

  it('wraps a hue outside 0..360 instead of clamping it', () => {
    expect(hslToColor(-120, 1, 0.5)).toBe(hslToColor(240, 1, 0.5))
    expect(hslToColor(480, 1, 0.5)).toBe(hslToColor(120, 1, 0.5))
  })

  it('answers a colour inside the 24-bit range for any theme', () => {
    for (const accentHue of [-720, -1, 0, 45, 220.44, 359, 1_080]) {
      for (const isDark of [false, true]) {
        const color = shadowColor({ accentHue, isDark })
        expect(color).toBeGreaterThanOrEqual(0)
        expect(color).toBeLessThanOrEqual(0xFFFFFF)
        expect(Number.isInteger(color)).toBe(true)
      }
    }
  })

  it('keeps the hue and darkens for dark mode', () => {
    const light = shadowColor({ accentHue: 220.44, isDark: false })
    const dark = shadowColor({ accentHue: 220.44, isDark: true })
    const channel = (color: number, shift: number) => (color >> shift) & 0xFF

    expect(dark).not.toBe(light)
    // Same hue family: dark mode is the darker of the two on every channel.
    expect(channel(dark, 16)).toBeLessThan(channel(light, 16))
    expect(channel(dark, 8)).toBeLessThan(channel(light, 8))
    expect(channel(dark, 0)).toBeLessThan(channel(light, 0))
  })

  it('clamps saturation and lightness instead of producing a channel overflow', () => {
    expect(hslToColor(0, 4, 4)).toBe(0xFFFFFF)
    expect(hslToColor(0, -1, -1)).toBe(0x000000)
  })
})
