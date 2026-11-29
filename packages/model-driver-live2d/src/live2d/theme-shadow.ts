/**
 * The shadow's colour, from the host's accent.
 *
 * The legacy renderer sampled a hidden `<div bg="primary-400 dark:primary-500">` with `getComputedStyle` on a
 * `requestAnimationFrame` timer, ten frames apart, because the accent hue is animated in CSS and CSS animations emit no
 * events. That is a DOM read per six frames per mounted model, and it is why the old code needed an unmount guard for a
 * loop that could outlive its model (and its OOM note).
 *
 * The driver does not need any of it: `HostServices.theme` hands over `accentHue` and `isDark` and notifies on change,
 * so the colour is computed as a value. HSL at a fixed saturation is not the host's OKLCH palette exactly — this is a
 * soft shadow at 20 % alpha, where the difference is not resolvable on screen — but it tracks the same hue.
 */

/** What the shadow needs from `HostServices.theme`. */
export interface ShadowTheme {
  /** Degrees, any sign. */
  accentHue: number
  isDark: boolean
}

/**
 * Saturation and lightness per mode.
 *
 * Dark mode takes the darker, slightly more saturated colour: a light shadow on a dark stage is what the legacy
 * `primary-500` looked like beside the light mode's `primary-400`.
 */
const SATURATION = 0.7
const LIGHTNESS_LIGHT = 0.7
const LIGHTNESS_DARK = 0.55

/** HSL → `0xRRGGBB`. Hue in degrees; saturation and lightness in `0`..`1`. */
export function hslToColor(hue: number, saturation: number, lightness: number): number {
  const wrapped = ((hue % 360) + 360) % 360
  const s = Math.min(1, Math.max(0, saturation))
  const l = Math.min(1, Math.max(0, lightness))

  const chroma = (1 - Math.abs(2 * l - 1)) * s
  const section = wrapped / 60
  const x = chroma * (1 - Math.abs((section % 2) - 1))
  const [r, g, b] = section < 1
    ? [chroma, x, 0]
    : section < 2
      ? [x, chroma, 0]
      : section < 3
        ? [0, chroma, x]
        : section < 4
          ? [0, x, chroma]
          : section < 5
            ? [x, 0, chroma]
            : [chroma, 0, x]
  const m = l - chroma / 2

  const channel = (value: number) => Math.round(Math.min(1, Math.max(0, value + m)) * 255)
  return (channel(r) << 16) | (channel(g) << 8) | channel(b)
}

/** The drop shadow colour for one theme. */
export function shadowColor(theme: ShadowTheme): number {
  return hslToColor(theme.accentHue, SATURATION, theme.isDark ? LIGHTNESS_DARK : LIGHTNESS_LIGHT)
}
