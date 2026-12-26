/**
 * The driver-private handle on the renderer drawn by its own settings preview.
 *
 * The preview component creates the renderer and publishes it here for the driver's sibling panels. This is not
 * a mount registration and never leaves the MMD package: no host state, registry, session, cue envelope or
 * manager knows about it. A preview can only be driven through the renderer's own verbs.
 */
import type { CueRejection, ResetScope } from '@proj-airi/stage-renderer-sdk'
import type { RgbColor } from '@proj-airi/ui/color'

import type { MMDRenderer, MMDRendererState } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { RendererMountReadinessState as Readiness, CueRejection as Rejection } from '@proj-airi/stage-renderer-sdk'
import { extractRgbPalette } from '@proj-airi/ui/color'
import { shallowRef } from 'vue'

import { expressionOptions, isLoopingMotion } from '../renderer/cues'

/** The renderer currently owned by the settings preview in this window. */
export const mmdPreviewRenderer = shallowRef<MMDRenderer>()

/** Its latest state, from the renderer's own state-change callback. */
export const mmdPreviewState = shallowRef<MMDRendererState>({ readiness: Readiness.UNMOUNTED })

export type MMDPreviewActionOutcome
  = | { ok: true }
    | { ok: false, reason: CueRejection }
    | { ok: false, error: string }

export function attachMMDPreview(renderer: MMDRenderer): void {
  mmdPreviewRenderer.value = renderer
  mmdPreviewState.value = renderer.state()
}

export function detachMMDPreview(renderer: MMDRenderer): void {
  if (mmdPreviewRenderer.value !== renderer)
    return
  mmdPreviewRenderer.value = undefined
  mmdPreviewState.value = { readiness: Readiness.UNMOUNTED }
}

export function syncMMDPreviewState(state: MMDRendererState): void {
  mmdPreviewState.value = state
}

function readyRenderer(): MMDRenderer | MMDPreviewActionOutcome {
  const renderer = mmdPreviewRenderer.value
  if (!renderer)
    return { ok: false, reason: Rejection.NO_TARGET }
  if (renderer.state().readiness !== Readiness.MODEL_LOADED)
    return { ok: false, reason: Rejection.RENDERER_NOT_READY }
  return renderer
}

function failed(cause: unknown): MMDPreviewActionOutcome {
  return { ok: false, error: errorMessageFrom(cause) ?? String(cause) }
}

export async function previewMMDExpression(key: string, options?: { intensity?: number, holdMs?: number }): Promise<MMDPreviewActionOutcome> {
  const renderer = readyRenderer()
  if ('ok' in renderer)
    return renderer
  try {
    const applied = await renderer.applyExpression(key, expressionOptions(options?.intensity, options?.holdMs))
    return applied ? { ok: true } : { ok: false, reason: Rejection.UNKNOWN_KEY }
  }
  catch (cause) {
    return failed(cause)
  }
}

export async function previewMMDMotion(key: string, repeat?: number): Promise<MMDPreviewActionOutcome> {
  const renderer = readyRenderer()
  if ('ok' in renderer)
    return renderer
  try {
    const finished = await renderer.playMotion(key, repeat)
    return finished || isLoopingMotion(repeat)
      ? { ok: true }
      : { ok: false, reason: Rejection.UNKNOWN_KEY }
  }
  catch (cause) {
    return failed(cause)
  }
}

export async function previewMMDReset(scope: ResetScope): Promise<MMDPreviewActionOutcome> {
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
export async function previewMMDColors(): Promise<RgbColor[]> {
  const captured = await mmdPreviewRenderer.value?.capture()
  if (!captured)
    return []
  return await extractRgbPalette(new Blob([captured.data], { type: captured.mime }))
}
