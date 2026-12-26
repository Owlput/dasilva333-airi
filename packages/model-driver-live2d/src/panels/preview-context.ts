/**
 * The driver-private handle on the renderer drawn by its own settings preview.
 *
 * The preview component creates the renderer and publishes it here for the driver's sibling panels. This is not
 * a mount registration and never leaves the Live2D package: no host state, registry, session, cue envelope or
 * manager knows about it. A preview can only be driven through the renderer's own verbs.
 */
import type { CueRejection, ResetScope } from '@proj-airi/stage-renderer-sdk'
import type { RgbColor } from '@proj-airi/ui/color'

import type { Live2DInspectableRenderer } from '../authoring/live'
import type { ExpressionHoldOptions } from '../live2d/expression'
import type { Live2DRendererState } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { RendererMountReadinessState as Readiness, CueRejection as Rejection } from '@proj-airi/stage-renderer-sdk'
import { extractRgbPalette } from '@proj-airi/ui/color'
import { shallowRef } from 'vue'

import { expressionOptions } from '../renderer/cues'

/** The renderer currently owned by the settings preview in this window. */
export const live2dPreviewRenderer = shallowRef<Live2DInspectableRenderer>()

/** Its latest state, from the renderer's own state-change callback. */
export const live2dPreviewState = shallowRef<Live2DRendererState>({ readiness: Readiness.UNMOUNTED })

export type Live2DPreviewActionOutcome
  = | { ok: true }
    | { ok: false, reason: CueRejection }
    | { ok: false, error: string }

export function attachLive2DPreview(renderer: Live2DInspectableRenderer): void {
  live2dPreviewRenderer.value = renderer
  live2dPreviewState.value = renderer.state()
}

export function detachLive2DPreview(renderer: Live2DInspectableRenderer): void {
  if (live2dPreviewRenderer.value !== renderer)
    return
  live2dPreviewRenderer.value = undefined
  live2dPreviewState.value = { readiness: Readiness.UNMOUNTED }
}

export function syncLive2DPreviewState(state: Live2DRendererState): void {
  live2dPreviewState.value = state
}

function readyRenderer(): Live2DInspectableRenderer | Live2DPreviewActionOutcome {
  const renderer = live2dPreviewRenderer.value
  if (!renderer)
    return { ok: false, reason: Rejection.NO_TARGET }
  if (renderer.state().readiness !== Readiness.MODEL_LOADED)
    return { ok: false, reason: Rejection.RENDERER_NOT_READY }
  return renderer
}

function failed(cause: unknown): Live2DPreviewActionOutcome {
  return { ok: false, error: errorMessageFrom(cause) ?? String(cause) }
}

export async function previewLive2DExpression(key: string, options?: ExpressionHoldOptions): Promise<Live2DPreviewActionOutcome> {
  const renderer = readyRenderer()
  if ('ok' in renderer)
    return renderer
  try {
    const applied = await renderer.applyExpression(key, expressionOptions(options?.intensity, options?.durationMs))
    return applied ? { ok: true } : { ok: false, reason: Rejection.UNKNOWN_KEY }
  }
  catch (cause) {
    return failed(cause)
  }
}

export async function previewLive2DMotion(key: string, repeat?: number): Promise<Live2DPreviewActionOutcome> {
  const renderer = readyRenderer()
  if ('ok' in renderer)
    return renderer
  try {
    await renderer.playMotion(key, repeat)
    return { ok: true }
  }
  catch {
    // Live2D's renderer rejects for an unknown key and for a repeat it cannot honour. Its cue translator maps both
    // to UNKNOWN_KEY, so the preview fails on the same raw-interface rule (P3-D36).
    return { ok: false, reason: Rejection.UNKNOWN_KEY }
  }
}

export async function previewLive2DReset(scope: ResetScope): Promise<Live2DPreviewActionOutcome> {
  const renderer = readyRenderer()
  if ('ok' in renderer)
    return renderer
  try {
    return await renderer.reset(scope)
      ? { ok: true }
      : { ok: false, reason: Rejection.UNSUPPORTED_CUE }
  }
  catch (cause) {
    return failed(cause)
  }
}

/** Return RGB values from the preview's current frame; the driver owns the frame and any color choice. */
export async function previewLive2DColors(): Promise<RgbColor[]> {
  const captured = await live2dPreviewRenderer.value?.capture()
  if (!captured)
    return []
  return await extractRgbPalette(new Blob([captured.data], { type: captured.mime }))
}
