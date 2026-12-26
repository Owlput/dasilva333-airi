/**
 * The panels entry.
 *
 * Only the declarations are asserted: resolving a component means importing a `.vue` file, which is the host's job
 * (`DriverPanelHost`) and needs an SFC build this Node suite does not have. What can be checked here is the part the
 * adapter validates — unique ids, labels an i18n lookup can try, a lazy factory per panel — plus the fact that the
 * driver declares the ten panels it advertises through `capabilities.panels`.
 *
 * The label check is the one that has teeth: a declaration is built outside any component instance, so its label
 * cannot be a `useI18n()` result. A key that is not under the driver's own namespace would render as itself in every
 * host that merged just this driver's bundle.
 */
import type { Live2DInspectableRenderer } from './authoring/live'

import { CueRejection, RendererMountReadinessState } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it, vi } from 'vitest'

import { declarations } from './panels'
import { attachLive2DPreview, detachLive2DPreview, previewLive2DExpression, previewLive2DMotion } from './panels/preview-context'

function fakePreviewRenderer(overrides: Partial<Live2DInspectableRenderer> = {}): Live2DInspectableRenderer {
  const renderer: Live2DInspectableRenderer = {
    state: () => ({ readiness: RendererMountReadinessState.MODEL_LOADED }),
    load: async () => ({ ok: true }),
    applyExpression: async () => true,
    applySpeechMouth: () => {},
    playMotion: async () => true,
    applyProfile: async () => 'applied',
    setGaze: () => true,
    setCaption: () => {},
    reset: async () => true,
    capture: async () => null,
    occupiesPoint: () => false,
    hitTest: () => null,
    stopAll: () => {},
    setVisible: () => {},
    setPaused: () => {},
    applyPointer: () => {},
    setPointerAt: () => {},
    dispose: () => {},
    onChange: () => () => {},
    atlases: () => [],
    replaceAtlas: async () => false,
    drawables: () => [],
    setDrawableHidden: () => true,
    parts: () => [],
    setPartHidden: () => true,
    parameters: () => [],
  }
  return { ...renderer, ...overrides }
}

describe('live2d panels', () => {
  it('declares the settings panels and devtools in order', () => {
    expect(declarations().map(panel => panel.id)).toEqual([
      'live2d-appearance',
      'live2d-parameters',
      'live2d-motion',
      'live2d-render',
      'live2d-prompt',
      'live2d-capabilities',
      'live2d-studio',
      'live2d-lhack',
      'live2d-devtools',
      'live2d-polaroid',
    ])
  })

  it('labels every panel with a key under the driver namespace', () => {
    for (const panel of declarations()) {
      expect(panel.label.startsWith('model-drivers.live2d.')).toBe(true)
      expect(typeof panel.component).toBe('function')
    }
  })

  it('gives every panel a unique id', () => {
    const ids = declarations().map(panel => panel.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('does not restrict its panels to a surface', () => {
    // A profile is editable with no stage in the window, so a `surfaces` filter would hide the only UI that can edit
    // it. The host decides where a panel is offered; the driver does not narrow it without a reason.
    for (const panel of declarations()) {
      expect(panel.surfaces).toBeUndefined()
      expect(panel.hostSurfaces).toBeUndefined()
    }
  })

  it('answers a fresh list each call, so a host cannot mutate the driver\'s declaration', () => {
    const first = declarations()
    first.push({
      id: 'injected',
      label: 'Injected',
      component: async () => ({ default: {} as never }),
    })

    expect(declarations()).toHaveLength(10)
  })
})

describe('live2d preview controls', () => {
  it('passes the cue wrapper\'s transient expression options to the raw renderer', async () => {
    const applyExpression = vi.fn(async () => true)
    const renderer = fakePreviewRenderer({ applyExpression })
    attachLive2DPreview(renderer)
    try {
      expect(await previewLive2DExpression('happy')).toEqual({ ok: true })
      expect(applyExpression).toHaveBeenCalledWith('happy', { durationMs: 2000 })
    }
    finally {
      detachLive2DPreview(renderer)
    }
  })

  it('maps a rejected raw playMotion to UNKNOWN_KEY, as the cue wrapper does', async () => {
    const playMotion = vi.fn(async () => {
      throw new Error('No motion `wave`')
    })
    const renderer = fakePreviewRenderer({ playMotion })
    attachLive2DPreview(renderer)
    try {
      expect(await previewLive2DMotion('wave')).toEqual({ ok: false, reason: CueRejection.UNKNOWN_KEY })
      expect(playMotion).toHaveBeenCalledWith('wave', undefined)
    }
    finally {
      detachLive2DPreview(renderer)
    }
  })
})
