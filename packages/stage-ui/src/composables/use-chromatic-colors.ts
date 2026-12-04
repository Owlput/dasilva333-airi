import { useTheme } from '@proj-airi/ui'
import { computed } from 'vue'

import { buildChromaticAccent, buildChromaticPalette } from '../libs/chromatic-colors'

/**
 * The stage's chromatic accents for the current theme.
 *
 * NOTICE: the colors are CSS strings, not resolved values — the hue comes from the
 * `--chromatic-hue` custom property each app writes to the document root, so a change to it
 * repaints without re-rendering these refs. `useTheme()` is called here rather than passed
 * in so both app shells can drop their copy of the recipe (they previously carried three
 * near-identical computeds each).
 */
export function useChromaticColors() {
  const { isDark } = useTheme()

  const primaryColor = computed(() => buildChromaticAccent('primary', isDark.value))
  const secondaryColor = computed(() => buildChromaticAccent('secondary', isDark.value))
  const tertiaryColor = computed(() => buildChromaticAccent('tertiary', isDark.value))
  const colors = computed(() => buildChromaticPalette(isDark.value))

  return {
    primaryColor,
    secondaryColor,
    tertiaryColor,
    colors,
  }
}
