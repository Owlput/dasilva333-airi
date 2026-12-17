/**
 * How this driver draws, as opposed to what one model looks like.
 *
 * The contract puts these settings here rather than in AIRI: a driver that owns its mount also owns the knobs
 * that shape it (P3-D25). The legacy renderer kept ~38 window-global keys in a host Pinia store (the
 * `stage-ui-three` settings namespace, which this package must never read); a VRM mount starts with only the knobs
 * **its own per-instance view honours**, because a control that changes nothing is worse than a missing one.
 * Lights/skybox/camera-FOV/render-scale join only when the view honours them.
 *
 * **Two ports, one edit (P3-D28).** A knob has a live value (`sharedValue`, published on `input`) and a stored
 * record (`storage`, written on `change`). Same discipline as the live2d driver; see `DECISIONS-PHASE3.md`.
 *
 * ```text
 * settings.view                        VRMViewSettings — frame cap, blink, pointer follow. One per driver.
 * settings.motion                      VRMMotionSettings — which engine writes generated VRMAs for this driver.
 * ```
 *
 * There is no per-model settings record yet: a VRM model's look (placement, mesh visibility, resting face) is
 * the **profile body** (`profile.ts`), and custom VRMAs are model-namespaced records (`storage.ts`). A knob and
 * its record appear here only when a mount honours them.
 */
import type { HostServices, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

/**
 * The two ports this driver's live state travels through (same alias live2d uses; P3-D28).
 */
export type VRMStore = Pick<HostServices, 'storage' | 'sharedValue'>

/**
 * The renderer knobs that shape every mount of this driver.
 */
export interface VRMViewSettings {
  /**
   * Frame cap. `0` is uncapped (draw at the display's cadence); any other value skips model updates until
   * that many milliseconds per frame have elapsed — a VRM scene (skinned meshes + spring bones) is the most
   * expensive of the four formats, so the cap earns its place.
   */
  maxFps: number
  /** Procedural blink, applied through the expression manager between motion writes. */
  autoBlink: boolean
  /** Follow the host pointer stream with `vrm.lookAt`, until a GAZE cue overrides (plan §6.4). */
  mouseTracking: boolean
}

export const DEFAULT_VIEW_SETTINGS: VRMViewSettings = Object.freeze({
  maxFps: 0,
  autoBlink: true,
  mouseTracking: true,
})

/** The frame caps the UI offers; a cap is a schedule, not an arbitrary rate (see live2d FRAME_CAPS note). */
export const VRM_FRAME_CAPS = [0, 24, 30, 60] as const

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function booleanOrUndefined(value: unknown): boolean | undefined {
  return typeof value === 'boolean'
    ? value
    : undefined
}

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
export function normalizeViewSettings(value: unknown): VRMViewSettings {
  const raw = asRecord(value)
  const maxFps = numberOrUndefined(raw.maxFps)
  return {
    maxFps: maxFps === undefined
      ? DEFAULT_VIEW_SETTINGS.maxFps
      : Math.round(clamp(maxFps, 0, 240)),
    autoBlink: booleanOrUndefined(raw.autoBlink) ?? DEFAULT_VIEW_SETTINGS.autoBlink,
    mouseTracking: booleanOrUndefined(raw.mouseTracking) ?? DEFAULT_VIEW_SETTINGS.mouseTracking,
  }
}

export const VIEW_SETTINGS_KEY = 'settings.view'

/** What every window currently holds for the view knobs, or `undefined` when no window has published one. */
function liveViewSettings(store: VRMStore): VRMViewSettings | undefined {
  const value = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  return value === undefined
    ? undefined
    : normalizeViewSettings(value)
}

/**
 * The view settings a mount should draw with right now: live first (a window that opened mid-drag starts from
 * what is on screen), storage as fallback, defaults as the fallback's fallback.
 */
export async function readViewSettings(store: VRMStore): Promise<VRMViewSettings> {
  const live = liveViewSettings(store)
  if (live)
    return live
  return normalizeViewSettings(await store.storage.get<unknown>(VIEW_SETTINGS_KEY))
}

/** Publish a knob to every window now, without touching the backend. */
export function previewViewSettings(
  store: VRMStore,
  current: VRMViewSettings,
  patch: Partial<VRMViewSettings>,
): VRMViewSettings {
  const next = normalizeViewSettings({
    ...current,
    ...patch,
  })
  store.sharedValue.set(VIEW_SETTINGS_KEY, next)
  return next
}

/** Write whichever view settings are live into the record; a no-op when nothing was previewed. */
export async function commitViewSettings(store: VRMStore): Promise<void> {
  const live = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  if (live === undefined)
    return
  await store.storage.set(VIEW_SETTINGS_KEY, normalizeViewSettings(live))
}

/** Publish and persist in one step, for a control that picks a discrete value rather than dragging. */
export async function writeViewSettings(
  store: VRMStore,
  current: VRMViewSettings,
  patch: Partial<VRMViewSettings>,
): Promise<VRMViewSettings> {
  const next = previewViewSettings(store, current, patch)
  await commitViewSettings(store)
  return next
}

/** Follow the live view settings; a removal is not delivered (same rule as live2d's watch). */
export function watchViewSettings(store: VRMStore, handler: (value: VRMViewSettings) => void): Unsubscribe {
  return store.sharedValue.watch<unknown>(VIEW_SETTINGS_KEY, (value) => {
    if (value !== undefined)
      handler(normalizeViewSettings(value))
  })
}

/**
 * Which engine writes generated motions for this driver.
 *
 * The pick is the driver's, not AIRI's: it decides what a VRM mount can be asked to do and lives in the
 * driver's own record beside `settings.view`. Hosts only send prompts; they never choose an engine.
 */
export type VRMMotionEngine = 'procedural' | 'flowmdm'

export interface VRMMotionSettings {
  engine: VRMMotionEngine
}

export const DEFAULT_MOTION_SETTINGS: VRMMotionSettings = Object.freeze({ engine: 'procedural' })

export const MOTION_SETTINGS_KEY = 'settings.motion'

export function normalizeMotionSettings(value: unknown): VRMMotionSettings {
  const raw = asRecord(value)
  return {
    engine: raw.engine === 'flowmdm'
      ? 'flowmdm'
      : 'procedural',
  }
}

/** The engine this driver is set to; live value first, stored record second, default last. */
export async function readMotionSettings(store: VRMStore): Promise<VRMMotionSettings> {
  const live = store.sharedValue.get<unknown>(MOTION_SETTINGS_KEY)
  if (live !== undefined)
    return normalizeMotionSettings(live)
  return normalizeMotionSettings(await store.storage.get<unknown>(MOTION_SETTINGS_KEY))
}

/** Publish the engine to every window now, without touching the backend. */
export function previewMotionSettings(store: VRMStore, current: VRMMotionSettings, patch: Partial<VRMMotionSettings>): VRMMotionSettings {
  const next = normalizeMotionSettings({
    ...current,
    ...patch,
  })
  store.sharedValue.set(MOTION_SETTINGS_KEY, next)
  return next
}

/** Write whichever engine is live into the record; a no-op when nothing was previewed. */
export async function commitMotionSettings(store: VRMStore): Promise<void> {
  const live = store.sharedValue.get<unknown>(MOTION_SETTINGS_KEY)
  if (live === undefined)
    return
  await store.storage.set(MOTION_SETTINGS_KEY, normalizeMotionSettings(live))
}

/** Publish and persist in one step, for a control that picks a discrete value. */
export async function writeMotionSettings(store: VRMStore, current: VRMMotionSettings, patch: Partial<VRMMotionSettings>): Promise<VRMMotionSettings> {
  const next = previewMotionSettings(store, current, patch)
  await commitMotionSettings(store)
  return next
}

/** Follow the live engine choice; a removal is not delivered (same rule as view settings). */
export function watchMotionSettings(store: VRMStore, handler: (value: VRMMotionSettings) => void): Unsubscribe {
  return store.sharedValue.watch<unknown>(MOTION_SETTINGS_KEY, (value) => {
    if (value !== undefined)
      handler(normalizeMotionSettings(value))
  })
}
