import { afterEach, describe, expect, it, vi } from 'vitest'

import { themeColorFromPropertyOf } from './theme-color'

vi.mock('@proj-airi/stage-ui/libs', () => ({
  colorFromElement: vi.fn(),
  patchThemeSamplingHtml2CanvasClone: vi.fn(),
}))
vi.mock('@proj-airi/stage-ui/stores/settings', () => ({ useSettings: vi.fn() }))
vi.mock('@proj-airi/ui', () => ({ useTheme: vi.fn() }))
vi.mock('../stores/background', () => ({
  BackgroundKind: { Image: 'image', Wave: 'wave' },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('themeColorFromPropertyOf', () => {
  it('reads a CSS property from a mounted target', async () => {
    const target = {}
    const getPropertyValue = vi.fn(() => 'rgb(1, 2, 3)')
    vi.stubGlobal('document', { querySelector: vi.fn(() => target) })
    vi.stubGlobal('window', { getComputedStyle: vi.fn(() => ({ getPropertyValue })) })

    const result = await themeColorFromPropertyOf('.widgets.top-widgets .colored-area', 'background-color')()
    expect(result).toBe('rgb(1, 2, 3)')
    expect(getPropertyValue).toHaveBeenCalledWith('background-color')
  })

  it('returns an empty colour instead of rejecting when the target never mounts', async () => {
    vi.useFakeTimers()
    const getComputedStyle = vi.fn()
    vi.stubGlobal('document', { querySelector: () => null })
    vi.stubGlobal('window', { getComputedStyle })

    const pending = themeColorFromPropertyOf('.missing-wave-target', 'background-color')()
    const assertion = expect(pending).resolves.toBe('')
    await vi.runAllTimersAsync()
    await assertion
    expect(getComputedStyle).not.toHaveBeenCalled()
  })
})
