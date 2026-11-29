/**
 * How this driver draws, as opposed to what one model looks like.
 *
 * The contract puts these settings here rather than in AIRI: "every other one (render scale, physics switches,
 * blink/idle flags) belongs to the renderer and lives in `services.storage`" (`HostServices`, `HostThemeService`
 * note). The legacy renderer kept them in a host store, which is why a `live2d.vue` panel existed in `stage-ui` at
 * all; a driver that owns its mount also owns the knobs that shape it.
 *
 * Two records, because they change on different cadences and one of them is per model:
 *
 * ```text
 * settings.view                       Live2DViewSettings — frame cap, shadow, blink, pointer follow. One per driver.
 * settings.model.{modelId}.parameters Live2DParameterOverrides — the parameters a user pinned for one model.
 * ```
 *
 * Ambient motion is *not* here yet: it needs an engine this driver does not carry, and a settings record for a feature
 * nothing reads is exactly the "control that changes nothing" this file exists to stop. When that port lands it takes a
 * `settings.motion` key of its own, beside these.
 *
 * `settings.model.{modelId}.parameters` carries a trailing segment on purpose. A per-model record whose key ended at
 * the id would be a strict prefix of another model's record whenever one id starts with another (`model_1` and
 * `model_10`), so a scan or a sweep for one model would take the other's with it — the same hazard the host's key
 * table answers with `driverStoragePrefix` and a trailing `.` (P3-D24). `modelSettingsPrefix` is that trailing-dot
 * prefix, exported so a caller never builds it by hand.
 *
 * `settings.` is its own root, beside `model.` and `legacy.`, so a prefix scan for model records (`storage.ts`)
 * cannot see these and a scan for settings cannot see a model. Every member is optional on the way in and filled by
 * `normalize*` on the way out: a record written by an older build (or by hand) becomes defaults rather than a crash,
 * and a knob the UI sets does not have to restate the other five.
 */
import type { HostStorageInterface, ModelId, Unsubscribe } from '@proj-airi/stage-renderer-sdk'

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
  return typeof value === 'boolean' ? value : undefined
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

/** Read a stored view record into the shape this driver draws with. */
export function normalizeViewSettings(value: unknown): Live2DViewSettings {
  const raw = asRecord(value)
  const maxFps = numberOrUndefined(raw.maxFps)
  const followSpeed = numberOrUndefined(raw.followSpeed)
  return {
    maxFps: maxFps === undefined ? DEFAULT_VIEW_SETTINGS.maxFps : Math.round(clamp(maxFps, 0, 240)),
    shadow: booleanOrUndefined(raw.shadow) ?? DEFAULT_VIEW_SETTINGS.shadow,
    autoBlink: booleanOrUndefined(raw.autoBlink) ?? DEFAULT_VIEW_SETTINGS.autoBlink,
    mouseTracking: booleanOrUndefined(raw.mouseTracking) ?? DEFAULT_VIEW_SETTINGS.mouseTracking,
    followSpeed: followSpeed === undefined
      ? DEFAULT_VIEW_SETTINGS.followSpeed
      : clamp(followSpeed, 0.01, 1),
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

/** `settings.model.{modelId}.parameters` — one model's pinned parameters. */
export const modelParametersKey = (modelId: ModelId) => `${modelSettingsPrefix(modelId)}parameters`

export async function readViewSettings(storage: HostStorageInterface): Promise<Live2DViewSettings> {
  return normalizeViewSettings(await storage.get<unknown>(VIEW_SETTINGS_KEY))
}

export async function readModelParameters(storage: HostStorageInterface, modelId: ModelId): Promise<Live2DParameterOverrides> {
  return normalizeParameterOverrides(await storage.get<unknown>(modelParametersKey(modelId)))
}

/**
 * Merge a patch into the stored view settings.
 *
 * A merge, not a replacement: a panel sets one knob at a time, and a wholesale write would silently reset the five it
 * did not mention. The read happens here so two knobs changed in the same tick both survive.
 */
export async function writeViewSettings(storage: HostStorageInterface, patch: Partial<Live2DViewSettings>): Promise<Live2DViewSettings> {
  const next = normalizeViewSettings({ ...await readViewSettings(storage), ...patch })
  await storage.set(VIEW_SETTINGS_KEY, next)
  return next
}

/** Replace one model's parameter overrides wholesale. */
export async function writeModelParameters(
  storage: HostStorageInterface,
  modelId: ModelId,
  parameters: Live2DParameterOverrides,
): Promise<Live2DParameterOverrides> {
  const next = normalizeParameterOverrides(parameters)
  await storage.set(modelParametersKey(modelId), next)
  return next
}

/** Set one parameter override, or clear it by passing `undefined`. */
export async function setModelParameter(
  storage: HostStorageInterface,
  modelId: ModelId,
  parameterId: string,
  value: number | undefined,
): Promise<Live2DParameterOverrides> {
  const parameters = { ...await readModelParameters(storage, modelId) }
  if (value === undefined)
    delete parameters[parameterId]
  else
    parameters[parameterId] = value
  return writeModelParameters(storage, modelId, parameters)
}

export function watchViewSettings(storage: HostStorageInterface, handler: (value: Live2DViewSettings) => void): Unsubscribe {
  return storage.watch<unknown>(VIEW_SETTINGS_KEY, value => handler(normalizeViewSettings(value)))
}

export function watchModelParameters(
  storage: HostStorageInterface,
  modelId: ModelId,
  handler: (value: Live2DParameterOverrides) => void,
): Unsubscribe {
  return storage.watch<unknown>(modelParametersKey(modelId), value => handler(normalizeParameterOverrides(value)))
}
