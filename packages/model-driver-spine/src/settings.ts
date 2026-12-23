/**
 * How this driver draws, as opposed to what one model looks like (P3-D25).
 *
 * The legacy renderer kept its Spine knobs in a host Pinia store under the settings namespace the driver must
 * never read (`packages/stage-ui-spine/src/stores/spine.ts`); this module ships exactly the knobs **the
 * driver's own view honours**, which for Spine is a short list: the frame cap and canvas resolution the
 * SpineCanvas honours, and the cross-fade the AnimationState applies to every track transition. Per-model
 * look (variant, skin, placement, idle set, animation speed) is the **profile body** (`profile.ts`), just as
 * in the other drivers.
 *
 * **Two ports, one edit (P3-D28)**: live value on `sharedValue` (published on input), stored record on
 * `storage` (written on change).
 *
 * ```text
 * settings.view    SpineViewSettings — frame cap, resolution multiplier, mix duration. One per driver.
 * ```
 */
import type { HostServices, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

/**
 * The two ports this driver's live state travels through (same alias live2d/VRM/MMD use; P3-D28).
 */
export type SpineStore = Pick<HostServices, 'storage' | 'sharedValue'>

/**
 * The renderer knobs that shape every mount of this driver.
 */
export interface SpineViewSettings {
  /**
   * Frame cap (`Model.vue`'s `maxFps`): `0` runs the canvas's own clock (which already throttles to the
   * skeleton's needs); any other value skips update+render until that many ms have elapsed. Spine redraws the
   * whole atlas every frame, so a cap is the cheapest perf knob there is.
   */
  maxFps: number
  /** Pixel-ratio multiplier on top of `min(devicePixelRatio, 2)` — buffer size, not CSS size. */
  renderScale: number
  /**
   * AnimationState default cross-fade, seconds (`Spine.vue`'s `defaultMixDuration`, legacy default 0.2). A
   * pose change without a mix snaps; a long mix makes emotion one-shots arrive late.
   */
  mixDuration: number
}

export const DEFAULT_VIEW_SETTINGS: SpineViewSettings = Object.freeze({
  maxFps: 0,
  renderScale: 1,
  mixDuration: 0.2,
})

/** The frame caps the UI offers; a cap is a schedule, not an arbitrary rate (see live2d FRAME_CAPS note). */
export const SPINE_FRAME_CAPS = [0, 24, 30, 60] as const

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {}
}

/** Read a stored view record into the shape this driver draws with (NaN/hand-edited values fall back). */
export function normalizeViewSettings(value: unknown): SpineViewSettings {
  const raw = asRecord(value)
  const maxFps = numberOrUndefined(raw.maxFps)
  const renderScale = numberOrUndefined(raw.renderScale)
  const mixDuration = numberOrUndefined(raw.mixDuration)
  return {
    maxFps: maxFps === undefined
      ? DEFAULT_VIEW_SETTINGS.maxFps
      : Math.round(clamp(maxFps, 0, 240)),
    renderScale: renderScale === undefined
      ? DEFAULT_VIEW_SETTINGS.renderScale
      : clamp(renderScale, 0.25, 2),
    // 0 is legitimate here (no cross-fade at all); the clamp floor is the floor of the format, not of taste.
    mixDuration: mixDuration === undefined
      ? DEFAULT_VIEW_SETTINGS.mixDuration
      : clamp(mixDuration, 0, 3),
  }
}

export const VIEW_SETTINGS_KEY = 'settings.view'

/** What every window currently holds for the view knobs, or `undefined` when no window has published one. */
function liveViewSettings(store: SpineStore): SpineViewSettings | undefined {
  const value = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  return value === undefined
    ? undefined
    : normalizeViewSettings(value)
}

/**
 * The view settings a mount should draw with right now: live first (a window that opened mid-drag starts
 * from what is on screen), storage as fallback, defaults as the fallback's fallback.
 */
export async function readViewSettings(store: SpineStore): Promise<SpineViewSettings> {
  const live = liveViewSettings(store)
  if (live)
    return live
  return normalizeViewSettings(await store.storage.get<unknown>(VIEW_SETTINGS_KEY))
}

/** Publish a knob to every window now, without touching the backend. */
export function previewViewSettings(
  store: SpineStore,
  current: SpineViewSettings,
  patch: Partial<SpineViewSettings>,
): SpineViewSettings {
  const next = normalizeViewSettings({
    ...current,
    ...patch,
  })
  store.sharedValue.set(VIEW_SETTINGS_KEY, next)
  return next
}

/** Write whichever view settings are live into the record; a no-op when nothing was previewed. */
export async function commitViewSettings(store: SpineStore): Promise<void> {
  const live = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  if (live === undefined)
    return
  await store.storage.set(VIEW_SETTINGS_KEY, normalizeViewSettings(live))
}

/** Publish and persist in one step, for a control that picks a discrete value rather than dragging. */
export async function writeViewSettings(
  store: SpineStore,
  current: SpineViewSettings,
  patch: Partial<SpineViewSettings>,
): Promise<SpineViewSettings> {
  const next = previewViewSettings(store, current, patch)
  await commitViewSettings(store)
  return next
}

/** Follow the live view settings; a removal is not delivered (same rule as the other drivers' watch). */
export function watchViewSettings(store: SpineStore, handler: (value: SpineViewSettings) => void): Unsubscribe {
  return store.sharedValue.watch<unknown>(VIEW_SETTINGS_KEY, (value) => {
    if (value !== undefined)
      handler(normalizeViewSettings(value))
  })
}
