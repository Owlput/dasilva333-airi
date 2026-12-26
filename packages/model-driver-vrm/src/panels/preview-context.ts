/**
 * The driver-private handle on the renderer drawn by its own settings preview.
 *
 * The preview component creates the renderer and publishes it here for the driver's sibling panels. This is not
 * a mount registration and never leaves the VRM package: no host state, registry, session, cue envelope or
 * manager knows about it. A preview can only be driven through the renderer's own verbs.
 */
import type { CueRejection, ResetScope } from '@proj-airi/stage-renderer-sdk'
import type { RgbColor } from '@proj-airi/ui/color'

import type { VRMRenderer, VRMRendererState } from '../renderer/interface'

import { errorMessageFrom } from '@moeru/std'
import { RendererMountReadinessState as Readiness, CueRejection as Rejection } from '@proj-airi/stage-renderer-sdk'
import { extractRgbPalette } from '@proj-airi/ui/color'
import { shallowRef } from 'vue'

import { expressionOptions, isLoopingMotion } from '../renderer/cues'

/** The renderer currently owned by the settings preview in this window. */
export const vrmPreviewRenderer = shallowRef<VRMRenderer>()

/** Its latest state, from the renderer's own state-change callback. */
export const vrmPreviewState = shallowRef<VRMRendererState>({ readiness: Readiness.UNMOUNTED })

export type VRMPreviewActionOutcome
  = | { ok: true }
    | { ok: false, reason: CueRejection }
    | { ok: false, error: string }

export function attachVRMPreview(renderer: VRMRenderer): void {
  vrmPreviewRenderer.value = renderer
  vrmPreviewState.value = renderer.state()
}

export function detachVRMPreview(renderer: VRMRenderer): void {
  if (vrmPreviewRenderer.value !== renderer)
    return
  vrmPreviewRenderer.value = undefined
  vrmPreviewState.value = { readiness: Readiness.UNMOUNTED }
}

export function syncVRMPreviewState(state: VRMRendererState): void {
  vrmPreviewState.value = state
}

function readyRenderer(): VRMRenderer | VRMPreviewActionOutcome {
  const renderer = vrmPreviewRenderer.value
  if (!renderer)
    return { ok: false, reason: Rejection.NO_TARGET }
  if (renderer.state().readiness !== Readiness.MODEL_LOADED)
    return { ok: false, reason: Rejection.RENDERER_NOT_READY }
  return renderer
}

function failed(cause: unknown): VRMPreviewActionOutcome {
  return { ok: false, error: errorMessageFrom(cause) ?? String(cause) }
}

export async function previewVRMExpression(key: string, options?: { intensity?: number, holdMs?: number }): Promise<VRMPreviewActionOutcome> {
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

export async function previewVRMMotion(key: string, repeat?: number): Promise<VRMPreviewActionOutcome> {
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

export async function previewVRMReset(scope: ResetScope): Promise<VRMPreviewActionOutcome> {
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
export async function previewVRMColors(): Promise<RgbColor[]> {
  const captured = await vrmPreviewRenderer.value?.capture()
  if (!captured)
    return []
  return await extractRgbPalette(new Blob([captured.data], { type: captured.mime }))
}
