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
 *
 * The same install answers the library's **idle** request. `MotionManager.update` calls
 * `startRandomMotion(groups.idle, IDLE)` every time the queue empties, and that call is patched here so the model's
 * motion policy (`../motion`) decides what happens next: a chosen rotation, in a chosen order, or nothing at all.
 * A cue always names its motion, so this one member is the whole of "what the avatar does on its own".
 */
import type { Live2DMotionPolicy } from '../motion'
import type { Live2DParameterOverrides, Live2DViewSettings } from '../settings'
import type { FocusTarget } from './focus'

import { keyOfMotion, parseMotionKey, pickIdleMotion } from '../motion'
import { createBlink, resetBlink, stepBlink } from './blink'
import { NEUTRAL_FOCUS, stepFocus } from './focus'

/** The bits of a Cubism core model this pipeline uses. */
export interface ParameterTarget {
  setParameterValueById: (id: string, value: number) => void
  /** Absent on a stripped-down fake; `undefined` for an id the model does not declare. */
  getParameterValueById?: (id: string) => number | undefined
}

/**
 * What the idle policy needs from the library's motion manager.
 *
 * `groups.idle` is the group the library itself treats as idle (`'Idle'` on Cubism 4), which is the pool a policy with
 * no explicit keys falls back to. `definitions` says how many motions that group declares and `motionGroups` which of
 * them actually loaded — a `null` slot is a motion file that failed to parse, and picking it would burn an idle slot on
 * a motion that cannot start.
 */
export interface MotionManagerTarget {
  update?: (model: unknown, now: number) => boolean
  groups?: { idle?: string }
  definitions?: Record<string, unknown[] | undefined>
  motionGroups?: Record<string, Array<unknown | null | undefined> | undefined>
  startRandomMotion?: (group: string, priority?: number) => Promise<boolean> | boolean
  startMotion?: (group: string, index: number, priority?: number) => Promise<boolean> | boolean
}

/** The bits of a `pixi-live2d-display` internal model this pipeline uses. */
export interface RenderTarget {
  coreModel?: ParameterTarget
  focusController?: { focus: (x: number, y: number, instant?: boolean) => void } | null
  motionManager?: MotionManagerTarget | null
}

export interface PipelineOptions {
  /** Read at each frame rather than captured: a panel edits these while the mount is running. */
  settings: () => Live2DViewSettings
  overrides: () => Live2DParameterOverrides
  /** Observed speech mouth, read per frame; `undefined` means the analyzer has no mouth value. */
  speechMouthOpen?: () => number | undefined
  /**
   * The idle policy this model is under, or `undefined` for the library's own behaviour.
   *
   * Read per idle request rather than captured, so a click in a panel lands on the next motion without a reload.
   */
  motionPolicy?: () => Live2DMotionPolicy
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

/**
 * `MotionPriority.IDLE`, spelled out.
 *
 * The library exports the enum from its Pixi bundle; importing it here would drag WebGL into a module that is pure
 * arithmetic on purpose (its suite runs in Node). The value is part of the library's public ordering and has been `1`
 * since the enum was introduced: `NONE = 0, IDLE = 1, NORMAL = 2, FORCE = 3`.
 */
const IDLE_PRIORITY = 1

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
 * The motions this model may play on its own: the policy's list, or the library's idle group when it names none.
 *
 * A slot the manager filled with `null` is a motion file that failed to load. The library's own random pick skips those,
 * and a policy that did not would spend every idle turn on a motion that cannot start — indistinguishable from `hold`.
 */
function idlePool(policy: Live2DMotionPolicy, manager: MotionManagerTarget): string[] {
  if (policy.idleKeys.length > 0)
    return policy.idleKeys

  const group = manager.groups?.idle
  const definitions = group ? manager.definitions?.[group] : undefined
  if (!group || !definitions)
    return []

  const loaded = manager.motionGroups?.[group]
  const keys: string[] = []
  for (let index = 0; index < definitions.length; index++) {
    if (loaded?.[index] === null)
      continue
    keys.push(keyOfMotion(group, index))
  }
  return keys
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

  /**
   * Replace the library's own idle pick with the policy's.
   *
   * `MotionManager.update` starts a random motion from `groups.idle` every time the queue empties, and that call is the
   * only thing this policy has to intercept: a cue always names its motion (`startMotion`), so answering this one member
   * decides what plays on its own. `hold` answers `false`, which leaves the model where the last motion put it; a pool
   * answers with the motion the order chose, falling back to the library's group when the policy names none.
   */
  const originalStartRandomMotion = manager.startRandomMotion
  const startMotion = manager.startMotion
  let idleCursor = 0
  let lastIdleKey: string | undefined

  if (originalStartRandomMotion && startMotion) {
    manager.startRandomMotion = function patchedStartRandomMotion(group: string, priority?: number) {
      const policy = options.motionPolicy?.()
      // No policy means the caller did not opt in, not "hold": keep the library's
      // default rather than freezing the avatar. Requests that are not the library's
      // idle start (named group or different priority) are the caller's random pick.
      if (!policy || priority !== IDLE_PRIORITY)
        return originalStartRandomMotion.call(manager, group, priority)

      if (policy.idle === 'hold')
        return Promise.resolve(false)

      const pick = pickIdleMotion(idlePool(policy, manager), policy.order, {
        previous: lastIdleKey,
        cursor: idleCursor,
        random,
      })
      if (!pick)
        return Promise.resolve(false)

      idleCursor = pick.cursor
      lastIdleKey = pick.key
      const parsed = parseMotionKey(pick.key)
      if (!parsed)
        return Promise.resolve(false)
      return Promise.resolve(startMotion.call(manager, parsed.group, parsed.index, priority ?? IDLE_PRIORITY))
    }
  }

  const read = (id: string, fallback: number): number => {
    const value = target.coreModel?.getParameterValueById?.(id)
    return typeof value === 'number' && Number.isFinite(value)
      ? value
      : fallback
  }

  manager.update = function patchedUpdate(model: unknown, seconds: number): boolean {
    const motionUpdated = original.call(manager, model, seconds)
    const settings = options.settings()
    const coreModel = target.coreModel

    // Milliseconds since the previous frame, clamped: a hidden window resumes with one enormous delta, and a blink that
    // shuts on it (the legacy renderer's five-second bug) is worse than a blink that shuts a frame later.
    const elapsed = lastAt === undefined
      ? 0
      : Math.max(0, Math.min(250, (seconds - lastAt) * 1_000))
    lastAt = seconds

    // Gaze uses the pointer while tracking is on and one exists; otherwise the mount's
    // drift. A missing or just-left pointer must not freeze the gaze, and tracking makes
    // the pointer the only drift canceler (P3-D31). `instant` because stepFocus already
    // smooths; two springs would lag.
    const pointer = settings.mouseTracking
      ? options.pointerTarget()
      : undefined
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

    if (coreModel) {
      applyParameterOverrides(coreModel, options.overrides())
      const speechMouthOpen = options.speechMouthOpen?.()
      if (speechMouthOpen !== undefined)
        coreModel.setParameterValueById('ParamMouthOpenY', Math.max(0, Math.min(1, speechMouthOpen)))
    }

    // `true` means "the eyes were handled this frame", which is what makes the library skip its own blink. Reporting a
    // motion's result instead would let both blink, on different clocks.
    return handledEyes || motionUpdated
  }

  return () => {
    manager.update = original
    if (originalStartRandomMotion)
      manager.startRandomMotion = originalStartRandomMotion
  }
}
