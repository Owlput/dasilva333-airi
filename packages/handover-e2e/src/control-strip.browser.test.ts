/**
 * The production ControlStrip mounted over its real Pinia settings store.
 * Web owns Shown/Closed (unmount); desktop owns Shown/Hidden (mount alive) plus
 * the Close action handled by the main page's Electron stage-window release.
 */
import { getDefaultControlStripButtons } from '@proj-airi/stage-ui/stores/settings/control-strip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { captureControlStripActions, mountControlStrip } from './support/control-strip-harness'

const platform = vi.hoisted(() => ({ electron: false }))

vi.mock('@proj-airi/stage-shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@proj-airi/stage-shared')>()
  return { ...actual, isStageTamagotchi: () => platform.electron }
})

let harness: Awaited<ReturnType<typeof mountControlStrip>> | undefined

beforeEach(() => {
  platform.electron = false
  localStorage.clear()
})

afterEach(() => {
  harness?.dispose()
  harness = undefined
  localStorage.clear()
})

describe('the ControlStrip Model Rendering button on web', () => {
  it('is part of the default mobile strip', () => {
    expect(getDefaultControlStripButtons().map(button => button.id)).toContain('actor-model-rendering')
  })

  it('left-click toggles Shown and Closed without entering Hidden', async () => {
    harness = await mountControlStrip({ mode: 'mobile' })
    const { controlStripStore, modelButton, settle } = harness
    const button = modelButton()

    expect(button.title).toContain('Model Rendering: Shown (Green)')
    expect(controlStripStore.modelRenderingEnabled).toBe(true)
    expect(controlStripStore.modelVisible).toBe(true)

    button.click()
    await settle()

    expect(button.title).toContain('Model Rendering: Closed (Red)')
    expect(controlStripStore.modelRenderingEnabled).toBe(false)
    expect(controlStripStore.modelVisible).toBe(true)
    expect(controlStripStore.stageEnabled).toBe(true)

    button.click()
    await settle()

    expect(button.title).toContain('Model Rendering: Shown (Green)')
    expect(controlStripStore.modelRenderingEnabled).toBe(true)
    expect(controlStripStore.modelVisible).toBe(true)
  })

  it('right-click does not dispatch the desktop window-close action or hide the model', async () => {
    harness = await mountControlStrip({ mode: 'mobile' })
    const { controlStripStore, modelButton, settle } = harness
    const capture = captureControlStripActions()

    try {
      modelButton().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
      await settle()

      expect(capture.actions).toEqual([])
      expect(controlStripStore.modelRenderingEnabled).toBe(true)
      expect(controlStripStore.modelVisible).toBe(true)
      expect(controlStripStore.stageEnabled).toBe(true)
    }
    finally {
      capture.stop()
    }
  })
})

describe('the ControlStrip Model Rendering button on desktop', () => {
  beforeEach(() => {
    platform.electron = true
  })

  it('is part of the default desktop strip', () => {
    expect(getDefaultControlStripButtons().map(button => button.id)).toContain('actor-model-rendering')
  })

  it('left-click toggles Shown and Hidden without closing the window or unloading the mount', async () => {
    harness = await mountControlStrip({ mode: 'desktop' })
    const { controlStripStore, modelButton, settle } = harness
    const button = modelButton()

    expect(button.title).toContain('Model Rendering: Shown (Green)')
    expect(controlStripStore.modelVisible).toBe(true)
    expect(controlStripStore.modelRenderingEnabled).toBe(true)
    expect(controlStripStore.stageEnabled).toBe(true)

    button.click()
    await settle()

    expect(button.title).toContain('Model Rendering: Hidden (Amber)')
    expect(controlStripStore.modelVisible).toBe(false)
    expect(controlStripStore.modelRenderingEnabled).toBe(true)
    expect(controlStripStore.stageEnabled).toBe(true)

    button.click()
    await settle()

    expect(button.title).toContain('Model Rendering: Shown (Green)')
    expect(controlStripStore.modelVisible).toBe(true)
    expect(controlStripStore.modelRenderingEnabled).toBe(true)
  })

  it('left-click reopens the Closed state without changing the mount flag', async () => {
    harness = await mountControlStrip({ mode: 'desktop' })
    const { controlStripStore, modelButton, settle } = harness
    const button = modelButton()

    controlStripStore.stageEnabled = false
    await settle()

    expect(button.title).toContain('Model Rendering: Closed (Red)')
    expect(controlStripStore.modelRenderingEnabled).toBe(true)

    button.click()
    await settle()

    expect(controlStripStore.stageEnabled).toBe(true)
    expect(controlStripStore.modelVisible).toBe(true)
    expect(controlStripStore.modelRenderingEnabled).toBe(true)
    expect(button.title).toContain('Model Rendering: Shown (Green)')
  })

  it('right-click dispatches the window-release action without toggling Hidden or the mount flag', async () => {
    harness = await mountControlStrip({ mode: 'desktop' })
    const { controlStripStore, modelButton, settle } = harness
    const capture = captureControlStripActions()

    try {
      const contextMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      modelButton().dispatchEvent(contextMenu)
      await settle()

      expect(contextMenu.defaultPrevented).toBe(true)
      expect(capture.actions).toEqual(['actor-model-rendering-close'])
      expect(controlStripStore.modelVisible).toBe(true)
      expect(controlStripStore.modelRenderingEnabled).toBe(true)
      expect(controlStripStore.stageEnabled).toBe(true)
    }
    finally {
      capture.stop()
    }
  })
})
