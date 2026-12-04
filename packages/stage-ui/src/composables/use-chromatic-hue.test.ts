import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { getEffectiveChroma, useSettingsTheme } from '../stores/settings/theme'
import { useChromaticHue } from './use-chromatic-hue'

// The accent strings are built from these custom properties, and `@proj-airi/ui`'s
// fallback.css recomputes the same chroma in CSS, so the names and the math are the contract.
describe('useChromaticHue', () => {
  const setProperty = vi.fn()
  const toggleClass = vi.fn()

  beforeEach(() => {
    setActivePinia(createPinia())
    setProperty.mockClear()
    toggleClass.mockClear()
    vi.stubGlobal('document', {
      documentElement: {
        style: { setProperty },
        classList: { toggle: toggleClass },
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('publishes the stored theme on first run', () => {
    useChromaticHue()

    expect(setProperty).toHaveBeenCalledWith('--chromatic-hue', '220.44')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma-multiplier', '1')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma', getEffectiveChroma(220.44, 1).toString())
    expect(toggleClass).toHaveBeenCalledWith('dynamic-hue', false)
  })

  it('republishes when the theme store changes', async () => {
    const theme = useSettingsTheme()
    useChromaticHue()
    setProperty.mockClear()

    theme.themeColorsHue = 30
    theme.themeColorsChromaMultiplier = 1.5
    await nextTick()

    expect(setProperty).toHaveBeenCalledWith('--chromatic-hue', '30')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma-multiplier', '1.5')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma', getEffectiveChroma(30, 1.5).toString())
  })

  it('follows the dynamic hue setting', async () => {
    const theme = useSettingsTheme()
    useChromaticHue()
    toggleClass.mockClear()

    theme.themeColorsHueDynamic = true
    await nextTick()

    expect(toggleClass).toHaveBeenCalledWith('dynamic-hue', true)
  })
})
