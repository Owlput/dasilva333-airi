import type { MaybeRefOrGetter } from 'vue'

import { toValue, watch } from 'vue'

import {
  DEFAULT_THEME_COLORS_CHROMA_MULTIPLIER,
  DEFAULT_THEME_COLORS_HUE,
  getEffectiveChroma,
} from '../stores/settings/theme'

/**
 * Publishes the theme's hue and chroma to the document root.
 *
 * The chromatic accents are CSS strings built from `--chromatic-hue` / `--chromatic-chroma`
 * rather than resolved colors, so the settings have to land on `:root` for every `oklch()`
 * in the app — including the ones in stylesheets this code never touches. The two web shells
 * and the desktop renderer each installed this watcher by hand.
 *
 * NOTICE: `@proj-airi/ui`'s `fallback.css` computes the same chroma expression in CSS for the
 * frame before this watcher runs; `getEffectiveChroma()` is the JS side of that contract.
 */
export function useChromaticHue(
  hue: MaybeRefOrGetter<number | undefined>,
  chromaMultiplier: MaybeRefOrGetter<number | undefined>,
) {
  watch(
    [
      () => toValue(hue) ?? DEFAULT_THEME_COLORS_HUE,
      () => toValue(chromaMultiplier) ?? DEFAULT_THEME_COLORS_CHROMA_MULTIPLIER,
    ],
    ([currentHue, currentMultiplier]) => {
      const { style } = document.documentElement
      style.setProperty('--chromatic-hue', currentHue.toString())
      style.setProperty('--chromatic-chroma-multiplier', currentMultiplier.toString())
      style.setProperty('--chromatic-chroma', getEffectiveChroma(currentHue, currentMultiplier).toString())
    },
    { immediate: true },
  )
}
