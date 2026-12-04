import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

import { getEffectiveChroma } from '../stores/settings/theme'
import { useChromaticHue } from './use-chromatic-hue'

// The accent strings are built from these custom properties, and `@proj-airi/ui`'s
// fallback.css recomputes the same chroma in CSS, so the names and the math are the contract.
describe('useChromaticHue', () => {
  const setProperty = vi.fn()

  beforeEach(() => {
    setProperty.mockClear()
    vi.stubGlobal('document', { documentElement: { style: { setProperty } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('publishes the defaults on first run', () => {
    useChromaticHue(ref(undefined), ref(undefined))

    expect(setProperty).toHaveBeenCalledWith('--chromatic-hue', '220.44')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma-multiplier', '1')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma', getEffectiveChroma(220.44, 1).toString())
  })

  it('republishes when either setting changes', async () => {
    const hue = ref(undefined as number | undefined)
    const multiplier = ref(undefined as number | undefined)
    useChromaticHue(hue, multiplier)
    setProperty.mockClear()

    hue.value = 30
    multiplier.value = 1.5
    await nextTick()

    expect(setProperty).toHaveBeenCalledWith('--chromatic-hue', '30')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma-multiplier', '1.5')
    expect(setProperty).toHaveBeenCalledWith('--chromatic-chroma', getEffectiveChroma(30, 1.5).toString())
  })
})
