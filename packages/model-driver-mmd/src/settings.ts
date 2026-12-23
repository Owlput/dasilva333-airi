/**
 * How this driver draws, as opposed to what one model looks like.
 *
 * The contract puts these settings here rather than in AIRI: a driver that owns its mount also owns the knobs
 * that shape it (P3-D25). The legacy renderer kept ~42 window-global keys in a host Pinia store (the
 * `stage-ui-mmd` settings namespace, which this package must never read); this driver ships exactly the knobs
 * **its own per-instance view honours** — and MMD.vue honours all of these, so none are dropped for honouring.
 * What is dropped for other reasons: the duplicate tracking/camera-rig keys, the per-window placement pair that
 * collided on one key, and the built-in-motion tombstone list.
 *
 * **Two ports, one edit (P3-D28).** A knob has a live value (`sharedValue`, published on `input`) and a stored
 * record (`storage`, written on `change`). Same discipline as the live2d and VRM drivers.
 *
 * ```text
 * settings.view                        MMDViewSettings — frame cap, blink, pointer follow, solvers, shading. One per driver.
 * ```
 *
 * There is no per-model settings record yet: an MMD model's look (placement, opacity, resting face, morph
 * overrides) is the **profile body** (`profile.ts`), and custom VMDs are model-namespaced records
 * (`storage.ts`).
 */
import type { HostServices, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

/**
 * The two ports this driver's live state travels through (same alias live2d uses; P3-D28).
 */
export type MMDStore = Pick<HostServices, 'storage' | 'sharedValue'>

/**
 * The renderer knobs that shape every mount of this driver.
 */
export interface MMDViewSettings {
  /**
   * Frame cap. `0` is uncapped (draw at the display's cadence); any other value skips model updates until
   * that many milliseconds per frame have elapsed. An MMD scene runs skinned meshes **and** an Ammo rigid-body
   * world, the most expensive combination of the four formats, so the cap earns its place.
   */
  maxFps: number
  /** Procedural blink through the `blink` morph slot (0.2 s sine on 1–6 s intervals, `blink.ts`). */
  autoBlink: boolean
  /** Follow the host pointer stream with the eye/head bones, until a GAZE cue overrides. */
  mouseTracking: boolean
  /** Ammo rigid-body cloth/hair simulation. Created at load, only toggled afterwards (NOTICE in the renderer). */
  physicsEnabled: boolean
  /** The helper's IK solver pass. */
  ikEnabled: boolean
  /** The grant (append-bone) solver that propagates 両目/親 bone authority. */
  grantEnabled: boolean
  /** Physics gravity magnitude, the legacy default verbatim (MMD units). */
  physicsGravity: number
  /**
   * Fraction of each material's albedo fed back as self-illumination. The load-time fixup replaces MMDLoader's
   * grey baked-ambient emissive with this glow; 0 flattens the shadow side, >0.8 washes the model out.
   */
  albedoGlow: number
  /** Pixel-ratio multiplier on top of `min(devicePixelRatio, 2)` — the perf knob for heavy rigs. */
  renderScale: number
  /** Vertical field of view of the framing camera. Legacy default 40; preview uses 30 and is separate. */
  cameraFov: number
}

export const DEFAULT_VIEW_SETTINGS: MMDViewSettings = Object.freeze({
  maxFps: 0,
  autoBlink: true,
  mouseTracking: true,
  physicsEnabled: true,
  ikEnabled: true,
  grantEnabled: true,
  physicsGravity: 98,
  albedoGlow: 0.45,
  renderScale: 1,
  cameraFov: 40,
})

/** The frame caps the UI offers; a cap is a schedule, not an arbitrary rate (see live2d FRAME_CAPS note). */
export const MMD_FRAME_CAPS = [0, 24, 30, 60] as const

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
export function normalizeViewSettings(value: unknown): MMDViewSettings {
  const raw = asRecord(value)
  const maxFps = numberOrUndefined(raw.maxFps)
  const physicsGravity = numberOrUndefined(raw.physicsGravity)
  const albedoGlow = numberOrUndefined(raw.albedoGlow)
  const renderScale = numberOrUndefined(raw.renderScale)
  const cameraFov = numberOrUndefined(raw.cameraFov)
  return {
    maxFps: maxFps === undefined
      ? DEFAULT_VIEW_SETTINGS.maxFps
      : Math.round(clamp(maxFps, 0, 240)),
    autoBlink: booleanOrUndefined(raw.autoBlink) ?? DEFAULT_VIEW_SETTINGS.autoBlink,
    mouseTracking: booleanOrUndefined(raw.mouseTracking) ?? DEFAULT_VIEW_SETTINGS.mouseTracking,
    physicsEnabled: booleanOrUndefined(raw.physicsEnabled) ?? DEFAULT_VIEW_SETTINGS.physicsEnabled,
    ikEnabled: booleanOrUndefined(raw.ikEnabled) ?? DEFAULT_VIEW_SETTINGS.ikEnabled,
    grantEnabled: booleanOrUndefined(raw.grantEnabled) ?? DEFAULT_VIEW_SETTINGS.grantEnabled,
    physicsGravity: physicsGravity === undefined
      ? DEFAULT_VIEW_SETTINGS.physicsGravity
      : clamp(physicsGravity, 0, 980),
    albedoGlow: albedoGlow === undefined
      ? DEFAULT_VIEW_SETTINGS.albedoGlow
      : clamp(albedoGlow, 0, 1),
    renderScale: renderScale === undefined
      ? DEFAULT_VIEW_SETTINGS.renderScale
      : clamp(renderScale, 0.25, 2),
    cameraFov: cameraFov === undefined
      ? DEFAULT_VIEW_SETTINGS.cameraFov
      : clamp(cameraFov, 10, 120),
  }
}

export const VIEW_SETTINGS_KEY = 'settings.view'

/** What every window currently holds for the view knobs, or `undefined` when no window has published one. */
function liveViewSettings(store: MMDStore): MMDViewSettings | undefined {
  const value = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  return value === undefined
    ? undefined
    : normalizeViewSettings(value)
}

/**
 * The view settings a mount should draw with right now: live first (a window that opened mid-drag starts from
 * what is on screen), storage as fallback, defaults as the fallback's fallback.
 */
export async function readViewSettings(store: MMDStore): Promise<MMDViewSettings> {
  const live = liveViewSettings(store)
  if (live)
    return live
  return normalizeViewSettings(await store.storage.get<unknown>(VIEW_SETTINGS_KEY))
}

/** Publish a knob to every window now, without touching the backend. */
export function previewViewSettings(
  store: MMDStore,
  current: MMDViewSettings,
  patch: Partial<MMDViewSettings>,
): MMDViewSettings {
  const next = normalizeViewSettings({
    ...current,
    ...patch,
  })
  store.sharedValue.set(VIEW_SETTINGS_KEY, next)
  return next
}

/** Write whichever view settings are live into the record; a no-op when nothing was previewed. */
export async function commitViewSettings(store: MMDStore): Promise<void> {
  const live = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  if (live === undefined)
    return
  await store.storage.set(VIEW_SETTINGS_KEY, normalizeViewSettings(live))
}

/** Publish and persist in one step, for a control that picks a discrete value rather than dragging. */
export async function writeViewSettings(
  store: MMDStore,
  current: MMDViewSettings,
  patch: Partial<MMDViewSettings>,
): Promise<MMDViewSettings> {
  const next = previewViewSettings(store, current, patch)
  await commitViewSettings(store)
  return next
}

/** Follow the live view settings; a removal is not delivered (same rule as live2d's watch). */
export function watchViewSettings(store: MMDStore, handler: (value: MMDViewSettings) => void): Unsubscribe {
  return store.sharedValue.watch<unknown>(VIEW_SETTINGS_KEY, (value) => {
    if (value !== undefined)
      handler(normalizeViewSettings(value))
  })
}
