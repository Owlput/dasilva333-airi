/**
 * How this driver draws, as opposed to what one model looks like.
 *
 * The contract puts these settings here rather than in AIRI: "every other one (render scale, physics switches,
 * blink/idle flags) belongs to the renderer and lives in `services.storage`" (`HostServices`, `HostThemeService`
 * note). The legacy renderer kept them in a host store, which is why a `live2d.vue` panel existed in `stage-ui` at
 * all; a driver that owns its mount also owns the knobs that shape it.
 *
 * **Two ports, one edit (P3-D28).** A knob has a live value and a stored record. While a control moves, `preview*`
 * writes the live value through `services.sharedValue`: every window's mount applies it immediately, this window's
 * preview without an await and another window's through the driver's channel, and no IndexedDB write happens. When
 * the interaction ends, the control calls `commit*`, which writes the durable record through `services.storage`.
 * The driver chooses that boundary — `input` is a live frame, `change` is a commit — so a drag never queues a
 * transaction per pointer move, and a hard kill of the window can still lose the last uncommitted frame, which is
 * exactly the value the user was still moving. A `write*` helper is the pair in one call, for a control that picks a
 * discrete value (a checkbox, a frame cap, a reset).
 *
 * Two records, because they change on different cadences and one of them is per model:
 *
 * ```text
 * settings.view                       Live2DViewSettings — frame cap, shadow, blink, pointer follow. One per driver.
 * settings.model.{modelId}.parameters Live2DParameterOverrides — the parameters a user pinned for one model.
 * ```
 *
 * The motion policy is not here: it is per model as well, but it is its own record and its own module (`motion.ts`,
 * `settings.model.{modelId}.motion`), because what a model plays on its own is not a shape of the drawing. Ambient
 * motion — the autoregressive engine behind `stage-ui`'s "motion magic" — is still not ported: it needs an engine this
 * driver does not carry, and a settings record for a feature nothing reads is exactly the "control that changes
 * nothing" this file exists to stop.
 *
 * `settings.model.{modelId}.parameters` carries a trailing segment on purpose. A per-model record whose key ended at
 * the id would be a strict prefix of another model's record whenever one id starts with another (`model_1` and
 * `model_10`), so a scan or a sweep for one model would take the other's with it — the same hazard the host's key
 * table answers with `driverStoragePrefix` and a trailing `.` (P3-D24). `modelSettingsPrefix` is that trailing-dot
 * prefix, exported so a caller never builds it by hand.
 *
 * `settings.` is its own root, beside `model.`, so a prefix scan for model records (`storage.ts`)
 * cannot see these and a scan for settings cannot see a model. Every member is optional on the way in and filled by
 * `normalize*` on the way out: a record written by an older build (or by hand) becomes defaults rather than a crash,
 * and a knob the UI sets does not have to restate the other five.
 */
import type { HostServices, ModelId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

/**
 * The two ports this driver's live state travels through.
 *
 * `storage` is the durable record, written when the driver says so; `sharedValue` is the value every window holds
 * while a control moves. A helper takes the container rather than the two handles so a panel, a mount and a test all
 * pass the same object (`HostServices` is structurally assignable to this).
 */
export type Live2DStore = Pick<HostServices, 'storage' | 'sharedValue'>

/** The renderer knobs that shape every mount of this driver. */
export interface Live2DViewSettings {
  /**
   * Frame cap. `0` is uncapped, which is what the contract calls "draw as fast as the window does"; any other value
   * skips model updates until that many milliseconds per frame have elapsed.
   */
  maxFps: number
  /** A soft drop shadow under the model. Part of the look, not of the model. */
  shadow: boolean
  /**
   * Blink.
   *
   * There is no "force blink" companion: the legacy renderer needed one because it hooked the motion manager and the
   * library's own blink was consequently starved on idle frames, so a second, explicit timer had to be able to take
   * over. This driver always writes the eyes from its own timer when `autoBlink` is on (`live2d/blink.ts`), so "on"
   * and "forced" would be the same state.
   */
  autoBlink: boolean
  /** Follow the pointer inside the mount's box with the head and eyes. */
  mouseTracking: boolean
  /** How fast the pointer follow settles, `0.01`..`1`. Higher is snappier. */
  followSpeed: number
  /**
   * Where the eyes sit on the model, as a percentage of its rendered width and height from the fit's centre (P3-D31).
   *
   * The library's focus controller turns the model about *its own centre*, which for a bust filling the box is the
   * chest. A cursor held at the model's eye level then reads as "look up" by the distance between the two, so the gaze
   * is systematically off by it. This is that distance, in the same percentage vocabulary the rest of the appearance
   * uses, so the head turns about the eyes instead of the chest. `y` grows **downward** like every other point in the
   * mount, so eyes above the centre are negative.
   */
  eyeOffset: { x: number, y: number }
}

/**
 * Parameter overrides, keyed by Cubism parameter id (`ParamAngleX`, …), applied after the motion update.
 *
 * A map rather than the legacy store's fixed field list: the id *is* the vocabulary, models disagree about which
 * parameters exist, and a user tuning `ParamBreathLevel` on one model should not need a driver release.
 */
export type Live2DParameterOverrides = Record<string, number>

export const DEFAULT_VIEW_SETTINGS: Live2DViewSettings = Object.freeze({
  maxFps: 0,
  shadow: true,
  autoBlink: true,
  mouseTracking: true,
  followSpeed: 0.5,
  // The fit's centre, which is what the library itself turns the model about. A user who wants the gaze to pivot at
  // the eyes moves this; nothing is guessed from the model, whose eye position is not part of its format.
  eyeOffset: Object.freeze({ x: 0, y: 0 }),
})

/**
 * The frame caps the UI offers, and the only values `normalizeViewSettings` keeps verbatim.
 *
 * A cap is a schedule (30, 60) rather than an arbitrary rate: anything else either fights the display's own refresh
 * or lands between two frames and drops one.
 */
export const LIVE2D_FRAME_CAPS = [0, 24, 30, 60] as const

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

/**
 * One point, as a percentage of the model's rendered size, clamped to the model itself.
 *
 * Each axis is normalized on its own: a record with a good `x` and a hand-edited `y` keeps the `x` instead of losing
 * both. Beyond ±100 % the pivot is outside the drawing, which is a typo rather than an intent.
 */
function normalizeEyeOffset(value: unknown): { x: number, y: number } {
  const raw = asRecord(value)
  const x = numberOrUndefined(raw.x)
  const y = numberOrUndefined(raw.y)
  return {
    x: x === undefined
      ? 0
      : clamp(x, -100, 100),
    y: y === undefined
      ? 0
      : clamp(y, -100, 100),
  }
}

/** Read a stored view record into the shape this driver draws with. */
export function normalizeViewSettings(value: unknown): Live2DViewSettings {
  const raw = asRecord(value)
  const maxFps = numberOrUndefined(raw.maxFps)
  const followSpeed = numberOrUndefined(raw.followSpeed)
  return {
    maxFps: maxFps === undefined
      ? DEFAULT_VIEW_SETTINGS.maxFps
      : Math.round(clamp(maxFps, 0, 240)),
    shadow: booleanOrUndefined(raw.shadow) ?? DEFAULT_VIEW_SETTINGS.shadow,
    autoBlink: booleanOrUndefined(raw.autoBlink) ?? DEFAULT_VIEW_SETTINGS.autoBlink,
    mouseTracking: booleanOrUndefined(raw.mouseTracking) ?? DEFAULT_VIEW_SETTINGS.mouseTracking,
    followSpeed: followSpeed === undefined
      ? DEFAULT_VIEW_SETTINGS.followSpeed
      : clamp(followSpeed, 0.01, 1),
    eyeOffset: normalizeEyeOffset(raw.eyeOffset),
  }
}

/**
 * Read one model's stored parameter overrides.
 *
 * Values are kept as written: a Cubism parameter's own range is not known until a model is loaded, and clamping here
 * to a guess would be a driver deciding a model's limits for it. `NaN`/`Infinity` are dropped because they would
 * poison every later `setParameterValueById`, and an empty id is dropped because it would never address anything.
 */
export function normalizeParameterOverrides(value: unknown): Live2DParameterOverrides {
  const parameters: Live2DParameterOverrides = {}
  for (const [id, parameter] of Object.entries(asRecord(value))) {
    if (id.length === 0 || !Number.isFinite(parameter))
      continue
    parameters[id] = parameter as number
  }
  return parameters
}

export const VIEW_SETTINGS_KEY = 'settings.view'

/** `settings.model.{modelId}` — the namespace of one model's settings, with its trailing separator. */
export const modelSettingsPrefix = (modelId: ModelId) => `settings.model.${modelId}.`

/**
 * `settings.model.{modelId}.parameters` — one model's pinned parameters.
 *
 * The same string addresses both ports: `storage` holds the record and `sharedValue` holds the value being edited,
 * because they are the same driver record at two stages of its life. Nothing reads a live key expecting it to be
 * durable, and nothing reads the durable key expecting it to be current (P3-D28).
 */
export const modelParametersKey = (modelId: ModelId) => `${modelSettingsPrefix(modelId)}parameters`

/** What every window currently holds for a knob, or `undefined` when no window has published one. */
function liveViewSettings(store: Live2DStore): Live2DViewSettings | undefined {
  const value = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  return value === undefined
    ? undefined
    : normalizeViewSettings(value)
}

/**
 * The view settings a mount should draw with right now.
 *
 * Live first: a window that opened while another one was dragging must start from what is on screen, not from the
 * last commit. Storage is the fallback, and the defaults are the fallback's fallback.
 */
export async function readViewSettings(store: Live2DStore): Promise<Live2DViewSettings> {
  const live = liveViewSettings(store)
  if (live)
    return live
  return normalizeViewSettings(await store.storage.get<unknown>(VIEW_SETTINGS_KEY))
}

/**
 * Publish a knob to every window now, without touching the backend.
 *
 * `current` is the editor's own state: a panel loaded the record (or the live value) once and has been applying its
 * patches since, so the merge base does not have to be re-read per pointer move — which is the whole point.
 */
export function previewViewSettings(
  store: Live2DStore,
  current: Live2DViewSettings,
  patch: Partial<Live2DViewSettings>,
): Live2DViewSettings {
  const next = normalizeViewSettings({
    ...current,
    ...patch,
  })
  store.sharedValue.set(VIEW_SETTINGS_KEY, next)
  return next
}

/**
 * Write whichever view settings are live into the record.
 *
 * A no-op when nothing was previewed: committing is the end of an interaction, and an interaction that changed
 * nothing must not turn a read into a write.
 */
export async function commitViewSettings(store: Live2DStore): Promise<void> {
  const live = store.sharedValue.get<unknown>(VIEW_SETTINGS_KEY)
  if (live === undefined)
    return
  await store.storage.set(VIEW_SETTINGS_KEY, normalizeViewSettings(live))
}

/** Publish and persist in one step, for a control that picks a discrete value rather than dragging. */
export async function writeViewSettings(
  store: Live2DStore,
  current: Live2DViewSettings,
  patch: Partial<Live2DViewSettings>,
): Promise<Live2DViewSettings> {
  const next = previewViewSettings(store, current, patch)
  await commitViewSettings(store)
  return next
}

/** The parameter overrides a mount should apply right now: the live map, else the stored one. */
export async function readModelParameters(store: Live2DStore, modelId: ModelId): Promise<Live2DParameterOverrides> {
  const key = modelParametersKey(modelId)
  const live = store.sharedValue.get<unknown>(key)
  if (live !== undefined)
    return normalizeParameterOverrides(live)
  return normalizeParameterOverrides(await store.storage.get<unknown>(key))
}

/** Publish one model's overrides to every window now. The record is written by `commitModelParameters`. */
export function previewModelParameters(
  store: Live2DStore,
  modelId: ModelId,
  parameters: Live2DParameterOverrides,
): Live2DParameterOverrides {
  const next = normalizeParameterOverrides(parameters)
  store.sharedValue.set(modelParametersKey(modelId), next)
  return next
}

/** Write one model's live overrides into its record. A no-op when nothing was previewed. */
export async function commitModelParameters(store: Live2DStore, modelId: ModelId): Promise<void> {
  const key = modelParametersKey(modelId)
  const live = store.sharedValue.get<unknown>(key)
  if (live === undefined)
    return
  await store.storage.set(key, normalizeParameterOverrides(live))
}

/** Publish and persist one model's whole override map. */
export async function writeModelParameters(
  store: Live2DStore,
  modelId: ModelId,
  parameters: Live2DParameterOverrides,
): Promise<Live2DParameterOverrides> {
  const next = previewModelParameters(store, modelId, parameters)
  await commitModelParameters(store, modelId)
  return next
}

/** Set one parameter override, or clear it by passing `undefined`. A discrete edit, so it commits. */
export async function setModelParameter(
  store: Live2DStore,
  modelId: ModelId,
  current: Live2DParameterOverrides,
  parameterId: string,
  value: number | undefined,
): Promise<Live2DParameterOverrides> {
  const parameters = { ...current }
  if (value === undefined)
    delete parameters[parameterId]
  else
    parameters[parameterId] = value
  return writeModelParameters(store, modelId, parameters)
}

/**
 * Follow the live view settings.
 *
 * A removal is not delivered: removing the live value means "no window is editing", and a mount keeps the settings
 * it was seeded with rather than jumping back to defaults.
 */
export function watchViewSettings(store: Live2DStore, handler: (value: Live2DViewSettings) => void): Unsubscribe {
  return store.sharedValue.watch<unknown>(VIEW_SETTINGS_KEY, (value) => {
    if (value !== undefined)
      handler(normalizeViewSettings(value))
  })
}

/** Follow one model's live parameter overrides, under the same removal rule as `watchViewSettings`. */
export function watchModelParameters(
  store: Live2DStore,
  modelId: ModelId,
  handler: (value: Live2DParameterOverrides) => void,
): Unsubscribe {
  return store.sharedValue.watch<unknown>(modelParametersKey(modelId), (value) => {
    if (value !== undefined)
      handler(normalizeParameterOverrides(value))
  })
}
