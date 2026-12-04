import { storeToRefs } from 'pinia'
import { watch } from 'vue'

import {
  DEFAULT_THEME_COLORS_CHROMA_MULTIPLIER,
  DEFAULT_THEME_COLORS_HUE,
  getEffectiveChroma,
  useSettingsTheme,
} from '../stores/settings/theme'

/**
 * Publishes the theme's hue and chroma to the document root, and toggles the `dynamic-hue`
 * animation class that makes the hue drift on its own.
 *
 * The chromatic accents are CSS strings built from `--chromatic-hue` / `--chromatic-chroma`
 * rather than resolved colors, so the settings have to land on `:root` for every `oklch()`
 * in the app — including the ones in stylesheets this code never touches. Each window that
 * draws a stage installs this once. It reads the theme store itself rather than taking refs,
 * so the shells hold no theme state at all.
 *
 * NOTICE: `@proj-airi/ui`'s `fallback.css` computes the same chroma expression in CSS for the
 * frame before this watcher runs; `getEffectiveChroma()` is the JS side of that contract.
 */
export function useChromaticHue() {
  const { themeColorsHue, themeColorsHueDynamic, themeColorsChromaMultiplier } = storeToRefs(useSettingsTheme())

  watch([themeColorsHue, themeColorsChromaMultiplier], ([hue, multiplier]) => {
    const currentHue = hue ?? DEFAULT_THEME_COLORS_HUE
    const currentMultiplier = multiplier ?? DEFAULT_THEME_COLORS_CHROMA_MULTIPLIER

    const { style } = document.documentElement
    style.setProperty('--chromatic-hue', currentHue.toString())
    style.setProperty('--chromatic-chroma-multiplier', currentMultiplier.toString())
    style.setProperty('--chromatic-chroma', getEffectiveChroma(currentHue, currentMultiplier).toString())
  }, { immediate: true })

  watch(themeColorsHueDynamic, (dynamic) => {
    document.documentElement.classList.toggle('dynamic-hue', Boolean(dynamic))
  }, { immediate: true })
}
