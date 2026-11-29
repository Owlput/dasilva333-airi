/**
 * The per-frame pipeline: everything this driver writes that a motion curve must not silently overwrite.
 *
 * Why a patch rather than more work in the ticker. `model.update(delta)` only accumulates time — the parameter work
 * happens inside `internalModel.update()`, which runs the expression manager, the library's eye blink, the focus
 * pass, physics and finally `coreModel.update()`. Anything written from the ticker lands *before* `saveParameters()`
 * and therefore before every one of those, so a motion curve would win on exactly the frames that matter. Patching
 * `motionManager.update` is the one seam that is after the motion advance and before the snapshot:
 *
 * ```text
 * internalModel.update()            (from the PIXI render pass)
 *   focusController.update(dt)      the library's own gaze spring
 *   saveParameters()                ← nothing above this line persists
 *   motionManager.update()          ← this patch: our writes join the snapshot
 *   expressions → library blink → updateFocus → physics → coreModel.update()
 *   loadParameters()                restores the snapshot
 * ```
 *
 * The library only blinks on a frame where no motion updated the eyes, which is why the blink lives here too: on an
 * idle model the motion is always advancing, so the library's blink would never run. This pipeline writes the eyes
 * itself and reports the frame as "the eyes were handled", which is what suppresses the library's blink.
 *
 * The gaze is set on the library's focus *controller* and not written to parameters: `updateFocus()` adds it after the
 * expressions (eye ±1, head ±30°, roll `x·y·−30`, body `x·10`), so writing it twice — the legacy renderer's
 * `base + current` block did exactly that — doubles the head angle.
 */
import type { Live2DParameterOverrides, Live2DViewSettings } from '../settings'
import type { FocusTarget } from './focus'

import { createBlink, resetBlink, stepBlink } from './blink'
import { NEUTRAL_FOCUS, stepFocus } from './focus'

/** The bits of a Cubism core model this pipeline uses. */
export interface ParameterTarget {
  setParameterValueById: (id: string, value: number) => void
  /** Absent on a stripped-down fake; `undefined` for an id the model does not declare. */
  getParameterValueById?: (id: string) => number | undefined
}

/** The bits of a `pixi-live2d-display` internal model this pipeline uses. */
export interface RenderTarget {
  coreModel?: ParameterTarget
  focusController?: { focus: (x: number, y: number, instant?: boolean) => void } | null
  motionManager?: { update?: (model: unknown, now: number) => boolean } | null
}

export interface PipelineOptions {
  /** Read at each frame rather than captured: a panel edits these while the mount is running. */
  settings: () => Live2DViewSettings
  overrides: () => Live2DParameterOverrides
  /**
   * The gaze the pointer asked for, normalized, or `undefined` while the pointer has never been inside the box.
   *
   * The mount owns the pointer subscription, so the answer arrives as a value instead of this module reaching for it.
   */
  pointerTarget: () => FocusTarget | undefined
  /** The drift target for a gaze the pointer is not steering; receives the frame's own clock, in seconds. */
  driftTarget: (seconds: number) => FocusTarget
  /** Seconds, on the view's clock. Defaults to `performance.now()`. */
  now?: () => number
  random?: () => number
}

const EYE_L = 'ParamEyeLOpen'
const EYE_R = 'ParamEyeROpen'

/**
 * Write every parameter override a user pinned for this model.
 *
 * No try/catch per key: `setParameterValueById` is a no-op for an id the model does not have, so a stale override left
 * over from another model costs nothing. `NaN` is still filtered, because that one is not a no-op — it poisons every
 * later frame.
 */
export function applyParameterOverrides(coreModel: ParameterTarget, overrides: Live2DParameterOverrides): void {
  for (const [id, value] of Object.entries(overrides)) {
    if (Number.isFinite(value))
      coreModel.setParameterValueById(id, value)
  }
}

/**
 * Install the pipeline on one internal model, and return the undo.
 *
 * One undo per install because the model is destroyed with its mount: a patch left behind on a shared prototype would
 * outlive the mount that installed it, which is the singleton bug this driver exists not to have.
 */
export function installRenderPipeline(target: RenderTarget, options: PipelineOptions): () => void {
  const manager = target.motionManager
  const original = manager?.update
  if (!manager || !original)
    return () => {}

  const random = options.random ?? Math.random
  const blink = createBlink(random)
  let lastAt: number | undefined
  let gaze: FocusTarget = NEUTRAL_FOCUS

  const read = (id: string, fallback: number): number => {
    const value = target.coreModel?.getParameterValueById?.(id)
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }

  manager.update = function patchedUpdate(model: unknown, seconds: number): boolean {
    const motionUpdated = original.call(manager, model, seconds)
    const settings = options.settings()
    const coreModel = target.coreModel

    // Milliseconds since the previous frame, clamped: a hidden window resumes with one enormous delta, and a blink that
    // shuts on it (the legacy renderer's five-second bug) is worse than a blink that shuts a frame later.
    const elapsed = lastAt === undefined ? 0 : Math.max(0, Math.min(250, (seconds - lastAt) * 1_000))
    lastAt = seconds

    // Gaze: the pointer while tracking is on **and there is a pointer**, this mount's own drift otherwise. A cursor
    // that has never been inside this box, or one that just left it, is not a reason to stare dead ahead — and with
    // tracking on the pointer target is the only thing that can cancel the drift, so falling back is the whole of the
    // "an idle face stays alive" rule (P3-D31). `instant` because the smoothing belongs to `stepFocus`, and two
    // springs in series would lag visibly.
    const pointer = settings.mouseTracking ? options.pointerTarget() : undefined
    const targetPoint = pointer ?? options.driftTarget(seconds)
    gaze = stepFocus(gaze, targetPoint, settings.followSpeed)
    target.focusController?.focus(gaze.x, gaze.y, true)

    let handledEyes = false
    if (coreModel && settings.autoBlink) {
      // The face's own eye state is the blink's base, so an expression that shuts the eyes keeps them shut and a
      // half-lidded motion blinks from half-closed. Read before the blink writes, or the previous frame's blink becomes
      // this frame's base and the eyes ratchet shut.
      const eyes = stepBlink(blink, elapsed, read(EYE_L, 1), read(EYE_R, 1), random)
      coreModel.setParameterValueById(EYE_L, eyes.eyeLOpen)
      coreModel.setParameterValueById(EYE_R, eyes.eyeROpen)
      handledEyes = true
    }
    else if (!settings.autoBlink) {
      // Switching blinking off mid-blink must not leave the eyes at `0.4`; the next blink starts fresh.
      resetBlink(blink, random)
    }

    if (coreModel)
      applyParameterOverrides(coreModel, options.overrides())

    // `true` means "the eyes were handled this frame", which is what makes the library skip its own blink. Reporting a
    // motion's result instead would let both blink, on different clocks.
    return handledEyes || motionUpdated
  }

  return () => {
    manager.update = original
  }
}
