/**
 * The driver's own settings: normalization, the live/durable split, and the layout of the keys.
 *
 * Three kinds of case live here. The *normalization* cases are the ones that would otherwise appear as "the avatar
 * stopped blinking after an update" — a stored record from an older build, a hand-edited value, a `NaN` that would
 * poison every later parameter write. The *two-port* cases are P3-D28: a preview is visible in every window and
 * touches no record, a commit writes the live value exactly once, and a read prefers the live value so a mount that
 * loads mid-drag starts from the screen. The *layout* cases are the P3-D24 rule applied to this driver's third root:
 * `settings.` keys are dotted, never slashed, and a per-model record is namespaced under the model id so a scan for
 * one model cannot see another's.
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { createDriverSharedValue, createDriverSharedValueHub } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  commitModelParameters,
  commitViewSettings,
  DEFAULT_VIEW_SETTINGS,
  modelParametersKey,
  modelSettingsPrefix,
  normalizeParameterOverrides,
  normalizeViewSettings,
  previewModelParameters,
  previewViewSettings,
  readModelParameters,
  readViewSettings,
  setModelParameter,
  VIEW_SETTINGS_KEY,
  watchModelParameters,
  watchViewSettings,
  writeViewSettings,
} from './settings'

const DRIVER = 'ai.moeru.airi.test.settings'

/**
 * The two ports, over one memory map plus one in-memory hub — and a `dump` that proves which port a helper wrote.
 *
 * The hub has no channel here: the cross-window part is the SDK's, and this suite is about what the driver puts on
 * each of the two ports in any window.
 */
function memoryStore() {
  const values = new Map<string, unknown>()
  const storage: HostStorageInterface = {
    get: <T>(key: string) => Promise.resolve(values.get(key) as T | undefined),
    set: async <T>(key: string, value: T) => {
      values.set(key, value)
    },
    getBytes: (key: string) => {
      const value = values.get(key)
      return Promise.resolve(value instanceof Uint8Array
        ? value
        : undefined)
    },
    setBytes: async (key: string, bytes: Uint8Array) => {
      values.set(key, bytes)
    },
    remove: (key: string) => {
      values.delete(key)
      return Promise.resolve()
    },
    keys: () => Promise.resolve([
      ...values.keys(),
    ]),
    watch: () => () => {},
  }
  const sharedValue = createDriverSharedValue(createDriverSharedValueHub(), DRIVER)
  return {
    storage,
    sharedValue,
    dump: () => Object.fromEntries(values),
  }
}

describe('live2d view settings', () => {
  it('answers the defaults for anything unreadable', () => {
    expect(normalizeViewSettings(undefined)).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings(null)).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings('view')).toEqual(DEFAULT_VIEW_SETTINGS)
    expect(normalizeViewSettings({ unknown: 1 })).toEqual(DEFAULT_VIEW_SETTINGS)
  })

  it('keeps a readable record rather than resetting it', () => {
    expect(normalizeViewSettings({
      maxFps: 30,
      shadow: false,
      autoBlink: false,
      mouseTracking: false,
      followSpeed: 0.2,
      eyeOffset: { x: 5, y: -25 },
    })).toEqual({
      maxFps: 30,
      shadow: false,
      autoBlink: false,
      mouseTracking: false,
      followSpeed: 0.2,
      eyeOffset: { x: 5, y: -25 },
    })
  })

  it('normalizes the gaze origin one axis at a time', () => {
    // A record written before the setting existed is the fit centre, which is what the library itself uses.
    expect(normalizeViewSettings({}).eyeOffset).toEqual({ x: 0, y: 0 })
    expect(normalizeViewSettings({ eyeOffset: 'view' }).eyeOffset).toEqual({ x: 0, y: 0 })
    // A hand-edited axis loses only itself, and an offset outside the drawing is a typo rather than an intent.
    expect(normalizeViewSettings({
      eyeOffset: { x: 12, y: 'up' },
    }).eyeOffset).toEqual({ x: 12, y: 0 })
    expect(normalizeViewSettings({
      eyeOffset: { x: 900, y: -900 },
    }).eyeOffset).toEqual({ x: 100, y: -100 })
    expect(normalizeViewSettings({
      eyeOffset: { x: Number.NaN, y: 3 },
    }).eyeOffset).toEqual({ x: 0, y: 3 })
  })

  it('clamps the two numbers and rounds a frame cap', () => {
    expect(normalizeViewSettings({ maxFps: -30 }).maxFps).toBe(0)
    expect(normalizeViewSettings({ maxFps: 10_000 }).maxFps).toBe(240)
    expect(normalizeViewSettings({ maxFps: 30.6 }).maxFps).toBe(31)
    expect(normalizeViewSettings({ maxFps: Number.NaN }).maxFps).toBe(0)
    expect(normalizeViewSettings({ followSpeed: 0 }).followSpeed).toBe(0.01)
    expect(normalizeViewSettings({ followSpeed: 9 }).followSpeed).toBe(1)
  })

  it('a merge write changes one knob and leaves the others alone', async () => {
    const store = memoryStore()
    const first = await writeViewSettings(store, DEFAULT_VIEW_SETTINGS, { maxFps: 60 })
    const next = await writeViewSettings(store, first, { shadow: false })

    expect(next).toEqual({ ...DEFAULT_VIEW_SETTINGS, maxFps: 60, shadow: false })
    expect(await readViewSettings(store)).toEqual(next)
  })

  it('a preview reaches every window and writes no record', () => {
    const store = memoryStore()
    const seen: unknown[] = []
    watchViewSettings(store, value => seen.push(value))

    const next = previewViewSettings(store, DEFAULT_VIEW_SETTINGS, { followSpeed: 0.9 })

    expect(store.sharedValue.get(VIEW_SETTINGS_KEY)).toEqual(next)
    expect(seen).toEqual([next])
    // The whole point of the split: the drag is live and the backend has not been touched.
    expect(store.dump()).toEqual({})
  })

  it('a commit writes the live value once, and does nothing without one', async () => {
    const store = memoryStore()

    await commitViewSettings(store)
    expect(store.dump()).toEqual({})

    const live = previewViewSettings(store, DEFAULT_VIEW_SETTINGS, { autoBlink: false })
    await commitViewSettings(store)
    expect(store.dump()).toEqual({ [VIEW_SETTINGS_KEY]: live })
  })

  it('reads the live value first, so a mount that loads mid-drag matches the screen', async () => {
    const store = memoryStore()
    await writeViewSettings(store, DEFAULT_VIEW_SETTINGS, { maxFps: 30 })
    // A drag that has not been committed yet: newer than the record, and the record must not win.
    const live = previewViewSettings(store, { ...DEFAULT_VIEW_SETTINGS, maxFps: 30 }, { maxFps: 60 })

    expect(await readViewSettings(store)).toEqual(live)
    expect(store.dump()).toEqual({
      [VIEW_SETTINGS_KEY]: { ...DEFAULT_VIEW_SETTINGS, maxFps: 30 },
    })
  })
})

describe('live2d per-model parameters', () => {
  it('keeps every finite parameter and drops the rest', () => {
    // A computed key, so the empty id does not force every other key to be quoted.
    const emptyId = ''
    expect(normalizeParameterOverrides({
      ParamAngleX: 12,
      ParamEyeLOpen: Number.NaN,
      ParamBodyAngleZ: 'high',
      [emptyId]: 1,
    })).toEqual({ ParamAngleX: 12 })
  })

  it('does not clamp a value, because a model owns its own parameter ranges', () => {
    expect(normalizeParameterOverrides({ ParamAngleX: 1_000 }).ParamAngleX).toBe(1_000)
  })

  it('answers an empty record for a model that has none, rather than inventing one', async () => {
    const store = memoryStore()
    expect(await readModelParameters(store, 'model_1')).toEqual({})
  })

  it('sets and clears one parameter without disturbing the others', async () => {
    const store = memoryStore()
    const one = await setModelParameter(store, 'model_1', {}, 'ParamAngleX', 10)
    const two = await setModelParameter(store, 'model_1', one, 'ParamAngleY', 5)
    const cleared = await setModelParameter(store, 'model_1', two, 'ParamAngleX', undefined)

    expect(cleared).toEqual({ ParamAngleY: 5 })
  })

  it('previews a pin without a record, and commits it in one write', async () => {
    const store = memoryStore()
    const seen: unknown[] = []
    watchModelParameters(store, 'model_1', value => seen.push(value))

    const live = previewModelParameters(store, 'model_1', { ParamAngleX: 12 })
    expect(seen).toEqual([live])
    expect(store.dump()).toEqual({})
    expect(await readModelParameters(store, 'model_1')).toEqual(live)

    await commitModelParameters(store, 'model_1')
    expect(store.dump()).toEqual({ [modelParametersKey('model_1')]: live })
  })
})

describe('live2d settings layout', () => {
  it('namespaces every key with dots and no slash', () => {
    const keys = [
      VIEW_SETTINGS_KEY,
      modelParametersKey('model_1'),
    ]

    expect(keys).toEqual(['settings.view', 'settings.model.model_1.parameters'])
    for (const key of keys)
      expect(key).not.toContain('/')
  })

  it('gives a model a trailing-dot namespace, so one id cannot prefix another', async () => {
    const store = memoryStore()
    await setModelParameter(store, 'model_1', {}, 'ParamAngleX', 1)
    await setModelParameter(store, 'model_10', {}, 'ParamAngleX', 2)

    const prefix = modelSettingsPrefix('model_1')
    const model1Keys = Object.keys(store.dump()).filter(key => key.startsWith(prefix))

    // `model_10` starts with `model_1`, so a prefix without its trailing separator would have swept it up here.
    expect(prefix).toBe('settings.model.model_1.')
    expect(model1Keys).toEqual(['settings.model.model_1.parameters'])
    expect(modelParametersKey('model_10').startsWith(prefix)).toBe(false)
  })
})
