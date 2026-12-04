/**
 * Chromatic accent colors, as CSS strings.
 *
 * Each accent is the same `oklch` recipe with a hue offset applied to the `--chromatic-hue`
 * custom property; the light and dark variants differ only in the mix ratio and the partner
 * color. Both `apps/stage-web` and `apps/stage-pocket` render this recipe in their `App.vue`,
 * driven by the theme hue their settings store writes to the document root.
 */
const ACCENT_HUE_OFFSETS = {
  primary: 0,
  secondary: 180,
  tertiary: 60,
} as const

export type ChromaticAccent = keyof typeof ACCENT_HUE_OFFSETS

/** Page background that pairs with the accents in each theme. */
export function chromaticSurface(dark: boolean): string {
  return dark ? '#121212' : '#FFFFFF'
}

export function buildChromaticAccent(accent: ChromaticAccent, dark: boolean): string {
  const hue = `calc(var(--chromatic-hue) + ${ACCENT_HUE_OFFSETS[accent]})`
  const base = `oklch(95% var(--chromatic-chroma-900) ${hue})`
  return dark
    ? `color-mix(in srgb, ${base} 70%, oklch(50% 0 360))`
    : `color-mix(in srgb, ${base} 90%, oklch(90% 0 360))`
}

/** The accent triple plus the surface color, in the order stage transitions expect. */
export function buildChromaticPalette(dark: boolean): string[] {
  return [
    buildChromaticAccent('primary', dark),
    buildChromaticAccent('secondary', dark),
    buildChromaticAccent('tertiary', dark),
    chromaticSurface(dark),
  ]
}
