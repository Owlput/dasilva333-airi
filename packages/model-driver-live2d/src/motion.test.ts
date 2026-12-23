/**
 * The motion policy: normalization, the two idle orders, the two ports, and the key layout.
 *
 * What can silently break here is a pool that names motions this model does not have (the renderer would then refuse to
 * start anything and the avatar would freeze), an order that repeats the motion that just ended (reads as a stutter), and
 * the live/durable split (a click that never reaches a second window, or a click that writes a record per event). Each of
 * those is a pure function, so they are tested without a renderer — the patched manager is `live2d/pipeline.test.ts`.
 */
import type { HostStorageInterface } from '@proj-airi/stage-renderer-sdk'

import type { Live2DMotionPolicy } from './motion'

import { createDriverSharedValue, createDriverSharedValueHub, HostWindowKind } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import {
  commitModelMotionPolicy,
  DEFAULT_MOTION_POLICY,
  isMotionAudioAudible,
  keyOfMotion,
  modelMotionKey,
  normalizeMotionPolicy,
  parseMotionKey,
  pickIdleMotion,
  previewModelMotionPolicy,
  readModelMotionPolicy,
  watchModelMotionPolicy,
  writeModelMotionPolicy,
} from './motion'
import { modelSettingsPrefix } from './settings'

const DRIVER = 'ai.moeru.airi.test.motion'

/** The two ports over one memory map plus one in-memory hub; `dump` proves which port a helper wrote. */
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

describe('live2d motion policy', () => {
  it('answers the defaults for anything unreadable, including a half-edited record', () => {
    expect(normalizeMotionPolicy(undefined)).toEqual(DEFAULT_MOTION_POLICY)
    expect(normalizeMotionPolicy('rotate')).toEqual(DEFAULT_MOTION_POLICY)
    expect(normalizeMotionPolicy({ idle: 'spin', order: 'shuffle', sound: 'yes' })).toEqual(DEFAULT_MOTION_POLICY)
  })

  it('keeps a readable record rather than resetting it', () => {
    expect(normalizeMotionPolicy({
      idle: 'hold',
      idleKeys: ['Idle#1', 'Wave#0'],
      order: 'sequential',
      sound: false,
    })).toEqual({
      idle: 'hold',
      idleKeys: ['Idle#1', 'Wave#0'],
      order: 'sequential',
      sound: false,
    })
  })

  it('drops a key the renderer could not address, and a duplicate, but keeps the order', () => {
    const policy = normalizeMotionPolicy({
      idleKeys: [
        'Wave#2',
        'Idle',
        'Wave#2',
        'Idle#x',
        '',
        7,
        'Idle#0',
      ],
    })

    // A malformed key would make the idle picker start nothing at all, which is a frozen avatar, not a typo.
    expect(policy.idleKeys).toEqual(['Wave#2', 'Idle#0'])
  })

  it('splits a motion key strictly, so a hand-edited record cannot silently play index 0', () => {
    expect(parseMotionKey('Idle#3')).toEqual({ group: 'Idle', index: 3 })
    expect(parseMotionKey('Idle')).toBeUndefined()
    expect(parseMotionKey('#1')).toBeUndefined()
    expect(parseMotionKey('Idle#x')).toBeUndefined()
    // A group name may itself contain the separator: the last one is the index.
    expect(parseMotionKey('My#Group#4')).toEqual({ group: 'My#Group', index: 4 })
    expect(keyOfMotion('Idle', 3)).toBe('Idle#3')
  })

  it('walks a sequential pool in list order and wraps', () => {
    const pool = ['Idle#0', 'Idle#1', 'Wave#0']
    const picks = [0, 1, 2, 3].map(cursor => pickIdleMotion(pool, 'sequential', {
      cursor,
      random: () => 0,
    }))

    expect(picks.map(pick => pick?.key)).toEqual(['Idle#0', 'Idle#1', 'Wave#0', 'Idle#0'])
    expect(picks.map(pick => pick?.cursor)).toEqual([1, 2, 3, 4])
  })

  it('never repeats the motion that just finished when picking at random', () => {
    const pool = ['Idle#0', 'Idle#1']
    // `random()` answers 0, so the first candidate is taken: the previous key must already be filtered out.
    expect(pickIdleMotion(pool, 'random', {
      previous: 'Idle#0',
      cursor: 0,
      random: () => 0,
    })?.key).toBe('Idle#1')
    // A one-key pool cannot avoid it, and a broken clock returning 1 must not index past the end.
    expect(pickIdleMotion(['Idle#0'], 'random', {
      previous: 'Idle#0',
      cursor: 0,
      random: () => 1,
    })?.key).toBe('Idle#0')
  })

  it('answers no pick for an empty pool, which is the "hold" case', () => {
    expect(pickIdleMotion([], 'random', {
      cursor: 0,
      random: () => 0,
    })).toBeUndefined()
    expect(pickIdleMotion([], 'sequential', {
      cursor: 0,
      random: () => 0,
    })).toBeUndefined()
  })

  it('keeps a per-model key that cannot prefix another model\'s record', () => {
    expect(modelMotionKey('model_1')).toBe(`${modelSettingsPrefix('model_1')}motion`)
    expect(modelMotionKey('model_1')).toBe('settings.model.model_1.motion')
    // The trailing dot is what keeps a scan for `model_1` from taking `model_10`'s record with it.
    expect(modelMotionKey('model_10').startsWith(modelMotionKey('model_1'))).toBe(false)
  })

  it('publishes a preview to the live port only, and commits the live value to the record', async () => {
    const store = memoryStore()
    const policy = {
      idle: 'hold',
      idleKeys: ['Wave#0'],
      order: 'sequential',
      sound: false,
    } satisfies Live2DMotionPolicy

    previewModelMotionPolicy(store, 'model_1', policy)
    expect(store.sharedValue.get(modelMotionKey('model_1'))).toEqual(policy)
    expect(store.dump()).toEqual({})

    await commitModelMotionPolicy(store, 'model_1')
    expect(store.dump()[modelMotionKey('model_1')]).toEqual(policy)
  })

  it('reads live-first, so a mount that loads mid-edit starts from the screen', async () => {
    const store = memoryStore()
    await store.storage.set(modelMotionKey('model_1'), { ...DEFAULT_MOTION_POLICY, idle: 'hold' })
    expect((await readModelMotionPolicy(store, 'model_1')).idle).toBe('hold')

    previewModelMotionPolicy(store, 'model_1', { ...DEFAULT_MOTION_POLICY, idle: 'rotate', order: 'sequential' })
    const live = await readModelMotionPolicy(store, 'model_1')
    expect(live.idle).toBe('rotate')
    expect(live.order).toBe('sequential')
  })

  it('writes and publishes in one step, and follows a later preview', async () => {
    const store = memoryStore()
    const written = await writeModelMotionPolicy(store, 'model_2', { ...DEFAULT_MOTION_POLICY, sound: false })
    expect(written.sound).toBe(false)
    expect(store.dump()[modelMotionKey('model_2')]).toEqual(written)

    const seen: boolean[] = []
    const unwatch = watchModelMotionPolicy(store, 'model_2', policy => seen.push(policy.sound))
    previewModelMotionPolicy(store, 'model_2', { ...DEFAULT_MOTION_POLICY, sound: true })
    unwatch()

    expect(seen).toEqual([true])
  })

  it('keeps a preview window silent but a stage window audible', () => {
    // Two mounts of one model: the library plays a motion's Sound from whichever one started it.
    expect(isMotionAudioAudible(HostWindowKind.SETTINGS)).toBe(false)
    expect(isMotionAudioAudible(HostWindowKind.PREVIEW)).toBe(false)
    expect(isMotionAudioAudible(HostWindowKind.STAGE)).toBe(true)
    expect(isMotionAudioAudible(HostWindowKind.ACTING)).toBe(true)
    // A dev route is `unknown`, and silencing it would hide a real regression behind a policy.
    expect(isMotionAudioAudible(undefined)).toBe(true)
  })
})
