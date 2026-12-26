/**
 * The driver's own index of what it is drawing.
 *
 * It exists because a driver panel is handed a surface and never a renderer (RFC §8.2: a caller names a surface, mount
 * identity is not stable), so these assertions are about exactly that contract: one answer per surface, the most recent
 * registration wins, a withdrawal restores the previous one, and a watcher that mounted late still hears the renderer
 * that is already there.
 */
import type { Live2DInspectableRenderer } from './live'

import { RendererMountReadinessState, RendererMountSurfaceKind } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { liveRendererFor, registerLiveRenderer, watchLiveRenderers } from './live'

function fakeRenderer(tag: string): Live2DInspectableRenderer & { tag: string } {
  return {
    tag,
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
}

const PREVIEW = RendererMountSurfaceKind.PREVIEW
const STAGE = RendererMountSurfaceKind.STAGE

describe('live renderers', () => {
  it('answers nothing for a surface with no renderer, and the registered one afterwards', () => {
    expect(liveRendererFor(PREVIEW)).toBeUndefined()

    const withdraw = registerLiveRenderer(PREVIEW, fakeRenderer('a'))
    expect(liveRendererFor(PREVIEW)).toBeDefined()
    expect(liveRendererFor(PREVIEW)).toMatchObject({ tag: 'a' })

    withdraw()
    expect(liveRendererFor(PREVIEW)).toBeUndefined()
  })

  it('answers the most recently registered renderer, and restores the previous one when it goes', () => {
    const withdrawFirst = registerLiveRenderer(PREVIEW, fakeRenderer('first'))
    const withdrawSecond = registerLiveRenderer(PREVIEW, fakeRenderer('second'))
    expect(liveRendererFor(PREVIEW)).toMatchObject({ tag: 'second' })

    withdrawSecond()
    expect(liveRendererFor(PREVIEW)).toMatchObject({ tag: 'first' })

    withdrawFirst()
    expect(liveRendererFor(PREVIEW)).toBeUndefined()
  })

  it('keeps one surface out of another\'s answer', () => {
    const withdrawStage = registerLiveRenderer(STAGE, fakeRenderer('stage'))

    expect(liveRendererFor(PREVIEW)).toBeUndefined()
    expect(liveRendererFor(STAGE)).toMatchObject({ tag: 'stage' })

    withdrawStage()
  })

  it('tells a watcher what is already drawing, then every change, and nothing after it stops', () => {
    const seen: Array<string | undefined> = []
    const stop = watchLiveRenderers(PREVIEW, renderer => seen.push((renderer as { tag?: string } | undefined)?.tag))

    // Immediate: a panel that mounted after the preview did not miss it.
    expect(seen).toEqual([undefined])

    const withdraw = registerLiveRenderer(PREVIEW, fakeRenderer('preview'))
    expect(seen).toEqual([undefined, 'preview'])

    withdraw()
    expect(seen).toEqual([undefined, 'preview', undefined])

    stop()
    registerLiveRenderer(PREVIEW, fakeRenderer('after-stop'))()
    expect(seen).toEqual([undefined, 'preview', undefined])
  })
})
