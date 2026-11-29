/**
 * The driver's own settings: normalization, the merge write, and the layout of the keys.
 *
 * Two kinds of case live here. The *normalization* cases are the ones that would otherwise appear as "the avatar
 * stopped blinking after an update" — a stored record from an older build, a hand-edited value, a `NaN` that would
 * poison every later parameter write. The *layout* cases are the P3-D24 rule applied to this driver's third root:
 * `settings.` keys are dotted, never slashed, and a per-model record is namespaced under the model id so a scan for
 * one model cannot see another's.
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_VIEW_SETTINGS,
  modelParametersKey,
  modelSettingsPrefix,
  normalizeParameterOverrides,
  normalizeViewSettings,
  readModelParameters,
  readViewSettings,
  setModelParameter,
  VIEW_SETTINGS_KEY,
  writeViewSettings,
} from './settings'

function memoryStorage(): HostStorageInterface & { dump: () => Record<string, unknown> } {
  const values = new Map<string, unknown>()
  return {
    get: <T>(key: string) => Promise.resolve(values.get(key) as T | undefined),
    set: async <T>(key: string, value: T) => {
      values.set(key, value)
    },
    remove: (key: string) => {
      values.delete(key)
      return Promise.resolve()
    },
    keys: () => Promise.resolve([...values.keys()]),
    watch: () => () => {},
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
    })).toEqual({
      maxFps: 30,
      shadow: false,
      autoBlink: false,
      mouseTracking: false,
      followSpeed: 0.2,
    })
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
    const storage = memoryStorage()
    await writeViewSettings(storage, { maxFps: 60 })
    const next = await writeViewSettings(storage, { shadow: false })

    expect(next).toEqual({ ...DEFAULT_VIEW_SETTINGS, maxFps: 60, shadow: false })
    expect(await readViewSettings(storage)).toEqual(next)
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
    const storage = memoryStorage()
    expect(await readModelParameters(storage, 'model_1')).toEqual({})
  })

  it('sets and clears one parameter without disturbing the others', async () => {
    const storage = memoryStorage()
    await setModelParameter(storage, 'model_1', 'ParamAngleX', 10)
    await setModelParameter(storage, 'model_1', 'ParamAngleY', 5)
    const cleared = await setModelParameter(storage, 'model_1', 'ParamAngleX', undefined)

    expect(cleared).toEqual({ ParamAngleY: 5 })
  })
})

describe('live2d settings layout', () => {
  it('namespaces every key with dots and no slash', () => {
    const keys = [VIEW_SETTINGS_KEY, modelParametersKey('model_1')]

    expect(keys).toEqual(['settings.view', 'settings.model.model_1.parameters'])
    for (const key of keys)
      expect(key).not.toContain('/')
  })

  it('gives a model a trailing-dot namespace, so one id cannot prefix another', async () => {
    const storage = memoryStorage()
    await setModelParameter(storage, 'model_1', 'ParamAngleX', 1)
    await setModelParameter(storage, 'model_10', 'ParamAngleX', 2)

    const prefix = modelSettingsPrefix('model_1')
    const model1Keys = Object.keys(storage.dump()).filter(key => key.startsWith(prefix))

    // `model_10` starts with `model_1`, so a prefix without its trailing separator would have swept it up here.
    expect(prefix).toBe('settings.model.model_1.')
    expect(model1Keys).toEqual(['settings.model.model_1.parameters'])
    expect(modelParametersKey('model_10').startsWith(prefix)).toBe(false)
  })
})
