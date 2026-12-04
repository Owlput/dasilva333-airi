import { describe, expect, it } from 'vitest'

import { buildChromaticAccent, buildChromaticPalette } from './chromatic-colors'

// Characterization of the recipe both app shells used to carry inline: the strings are the
// contract with the CSS custom properties each app writes, so a changed mix ratio or hue
// offset is a silent theme change rather than a visible error.
describe('chromatic accent colors', () => {
  it('builds the hue-offset accents the theme expects', () => {
    expect(buildChromaticAccent('primary', false)).toBe(
      'color-mix(in srgb, oklch(95% var(--chromatic-chroma-900) calc(var(--chromatic-hue) + 0)) 90%, oklch(90% 0 360))',
    )
    expect(buildChromaticAccent('secondary', false)).toBe(
      'color-mix(in srgb, oklch(95% var(--chromatic-chroma-900) calc(var(--chromatic-hue) + 180)) 90%, oklch(90% 0 360))',
    )
    expect(buildChromaticAccent('tertiary', false)).toBe(
      'color-mix(in srgb, oklch(95% var(--chromatic-chroma-900) calc(var(--chromatic-hue) + 60)) 90%, oklch(90% 0 360))',
    )
  })

  it('darkens the mix instead of swapping the hue', () => {
    expect(buildChromaticAccent('primary', true)).toBe(
      'color-mix(in srgb, oklch(95% var(--chromatic-chroma-900) calc(var(--chromatic-hue) + 0)) 70%, oklch(50% 0 360))',
    )
  })

  it('ends the palette with the surface color the transitions sit on', () => {
    expect(buildChromaticPalette(false).at(-1)).toBe('#FFFFFF')
    expect(buildChromaticPalette(true).at(-1)).toBe('#121212')
    expect(buildChromaticPalette(false)).toHaveLength(4)
  })
})
