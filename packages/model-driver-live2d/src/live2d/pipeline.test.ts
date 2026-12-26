/**
 * The pipeline's ordering, pinned with fakes.
 *
 * Every claim in `pipeline.ts` is a claim about *order*: the motion advances first, our writes land after it, the gaze
 * goes to the controller rather than to parameters, and the frame is reported as handled when the eyes were written.
 * A fake internal model records the calls, so a reordering shows up as a failing assertion instead of as a model whose
 * head turns the wrong amount in a running app.
 */
import type { Live2DMotionPolicy } from '../motion'
import type { Live2DParameterOverrides, Live2DViewSettings } from '../settings'
import type { MotionManagerTarget, ParameterTarget, RenderTarget } from './pipeline'

import { describe, expect, it } from 'vitest'

import { DEFAULT_MOTION_POLICY } from '../motion'
import { DEFAULT_VIEW_SETTINGS } from '../settings'
import { installRenderPipeline } from './pipeline'

interface Recording extends ParameterTarget {
  calls: Array<{ id: string, value: number }>
  writes: () => string[]
}

function recordingCoreModel(initial: Record<string, number> = {}): Recording {
  const values = new Map(Object.entries(initial))
  const calls: Array<{ id: string, value: number }> = []
  return {
    calls,
    setParameterValueById: (id, value) => {
      calls.push({ id, value })
      values.set(id, value)
    },
    getParameterValueById: id => values.get(id),
    writes: () => calls.map(call => call.id),
  }
}

function fakeModel(options: {
  settings?: Partial<Live2DViewSettings>
  overrides?: Live2DParameterOverrides
  motionUpdated?: boolean
  pointer?: { x: number, y: number }
  speechMouthOpen?: number
}) {
  const settings = {
    ...DEFAULT_VIEW_SETTINGS,
    ...options.settings,
  }
  const coreModel = recordingCoreModel({ ParamEyeLOpen: 1, ParamEyeROpen: 1 })
  const focusCalls: Array<{ x: number, y: number, instant?: boolean }> = []
  const order: string[] = []

  const target: RenderTarget = {
    coreModel,
    focusController: {
      focus: (x, y, instant) => {
        order.push('focus')
        focusCalls.push({
          x,
          y,
          ...(instant === undefined
            ? {}
            : { instant }),
        })
      },
    },
    motionManager: {
      update: () => {
        order.push('motion')
        return options.motionUpdated ?? true
      },
    },
  }

  const uninstall = installRenderPipeline(target, {
    settings: () => settings,
    overrides: () => options.overrides ?? {},
    speechMouthOpen: () => options.speechMouthOpen,
    pointerTarget: () => options.pointer,
    driftTarget: () => ({ x: 0.4, y: 0 }),
    random: () => 0,
  })

  return {
    target,
    coreModel,
    focusCalls,
    order,
    uninstall,
    settings,
  }
}

describe('live2d render pipeline', () => {
  it('writes an observed speech mouth after motion and parameter overrides', () => {
    const model = fakeModel({
      overrides: { ParamMouthOpenY: 0.2 },
      speechMouthOpen: 2,
    })
    model.target.motionManager!.update!({}, 1)

    const mouthCalls = model.coreModel.calls.filter(call => call.id === 'ParamMouthOpenY')
    expect(mouthCalls.at(-1)?.value).toBe(1)
    expect(model.coreModel.writes()).toContain('ParamMouthOpenY')
  })

  it('does not invent a mouth write when the analyzer has no mouth value', () => {
    const model = fakeModel({})
    model.target.motionManager!.update!({}, 1)

    expect(model.coreModel.writes()).not.toContain('ParamMouthOpenY')
  })

  it('advances the motion before writing anything, and reports the eyes as handled', () => {
    const model = fakeModel({})
    const handled = model.target.motionManager!.update!({}, 1)

    expect(model.order[0]).toBe('motion')
    expect(model.order).toContain('focus')
    expect(handled).toBe(true)
    expect(model.coreModel.writes()).toContain('ParamEyeLOpen')
    model.uninstall()
  })

  it('reports the motion result when blinking is off, so the library keeps its own blink', () => {
    const model = fakeModel({
      settings: { autoBlink: false },
      motionUpdated: false,
    })
    const handled = model.target.motionManager!.update!({}, 1)

    expect(handled).toBe(false)
    expect(model.coreModel.writes()).not.toContain('ParamEyeLOpen')
    model.uninstall()
  })

  it('sends the gaze to the focus controller and never to a parameter', () => {
    const model = fakeModel({
      pointer: { x: 1, y: -1 },
    })
    model.target.motionManager!.update!({}, 1)

    // `instant` keeps the smoothing in `stepFocus`; the first step covers half the distance at the default speed.
    expect(model.focusCalls.at(-1)).toEqual({ x: 0.5, y: -0.5, instant: true })
    expect(model.coreModel.writes()).not.toContain('ParamAngleX')
    model.uninstall()
  })

  it('drifts to its own target while tracking is off, and ignores the pointer', () => {
    const model = fakeModel({
      settings: { mouseTracking: false },
      pointer: { x: 1, y: 1 },
    })
    model.target.motionManager!.update!({}, 1)

    expect(model.focusCalls.at(-1)!.x).toBeGreaterThan(0)
    expect(model.focusCalls.at(-1)!.x).toBeLessThanOrEqual(0.4)
    model.uninstall()
  })

  it('drifts while tracking is on but there is no pointer, instead of staring dead ahead', () => {
    // The cursor has never entered this mount, or has just left it. Holding `NEUTRAL_FOCUS` there is the "frozen
    // gaze" bug: a pointer target always outranks the drift, so the fallback is the only thing that can keep the
    // face alive (P3-D31).
    const model = fakeModel({
      settings: { mouseTracking: true },
      pointer: undefined,
    })
    model.target.motionManager!.update!({}, 1)

    expect(model.focusCalls.at(-1)).toEqual({ x: 0.2, y: 0, instant: true })
    model.uninstall()
  })

  it('writes the parameter overrides every frame, and skips a NaN', () => {
    const model = fakeModel({
      overrides: { ParamAngleX: 12, ParamCheek: Number.NaN },
    })
    model.target.motionManager!.update!({}, 1)

    expect(model.coreModel.calls).toContainEqual({ id: 'ParamAngleX', value: 12 })
    expect(model.coreModel.calls.some(call => call.id === 'ParamCheek')).toBe(false)
    model.uninstall()
  })

  it('writes the eyes from the blink even with no override at all', () => {
    const model = fakeModel({})
    model.target.motionManager!.update!({}, 1)
    // The blink's first frame is the delay running out, so the eyes stay open — but they are written, not left alone.
    expect(model.coreModel.calls.filter(call => call.id === 'ParamEyeLOpen')).toHaveLength(1)
    model.uninstall()
  })

  it('restores the original update on uninstall', () => {
    const model = fakeModel({})
    const motionUpdates: string[] = []
    const original = () => {
      motionUpdates.push('original')
      return true
    }
    model.target.motionManager!.update = original
    // Reinstall over the recording update so the undo has a recognisable function to put back.
    const uninstall = installRenderPipeline(model.target, {
      settings: () => DEFAULT_VIEW_SETTINGS,
      overrides: () => ({}),
      pointerTarget: () => undefined,
      driftTarget: () => ({ x: 0, y: 0 }),
      random: () => 0,
    })
    expect(model.target.motionManager!.update).not.toBe(original)

    uninstall()
    expect(model.target.motionManager!.update).toBe(original)
    model.target.motionManager!.update!({}, 1)
    expect(motionUpdates).toEqual(['original'])
  })

  it('does nothing on a model with no motion manager, rather than throwing', () => {
    const undo = installRenderPipeline({}, {
      settings: () => DEFAULT_VIEW_SETTINGS,
      overrides: () => ({}),
      pointerTarget: () => undefined,
      driftTarget: () => ({ x: 0, y: 0 }),
    })
    expect(() => undo()).not.toThrow()
  })
})

interface IdleCall {
  group: string
  index: number
  priority?: number
}

/** A manager with only the members the idle policy touches, and two logs: one for each way a pick can land. */
function idleManager(options: {
  definitions?: Record<string, unknown[]>
  loaded?: Record<string, Array<unknown | null | undefined>>
} = {}) {
  const started: IdleCall[] = []
  const delegated: Array<{ group: string, priority?: number }> = []
  const manager: MotionManagerTarget = {
    update: () => false,
    groups: { idle: 'Idle' },
    definitions: options.definitions ?? {
      Idle: [{}, {}],
    },
    motionGroups: options.loaded ?? {
      Idle: [{}, {}],
    },
    startMotion: (group, index, priority) => {
      started.push({
        group,
        index,
        ...(priority === undefined
          ? {}
          : { priority }),
      })
      return Promise.resolve(true)
    },
    startRandomMotion: (group, priority) => {
      delegated.push({
        group,
        ...(priority === undefined
          ? {}
          : { priority }),
      })
      return Promise.resolve(true)
    },
  }
  return { manager, started, delegated }
}

function installIdle(manager: MotionManagerTarget, policy?: Live2DMotionPolicy, random = () => 0) {
  return installRenderPipeline({ motionManager: manager }, {
    settings: () => DEFAULT_VIEW_SETTINGS,
    overrides: () => ({}),
    ...(policy
      ? {
          motionPolicy: () => policy,
        }
      : {}),
    pointerTarget: () => undefined,
    driftTarget: () => ({ x: 0, y: 0 }),
    random,
  })
}

describe('live2d idle motion policy', () => {
  it('leaves the library alone when no policy was supplied', () => {
    const { manager, started, delegated } = idleManager()
    installIdle(manager)

    void manager.startRandomMotion!('Idle', 1)

    expect(delegated).toEqual([
      { group: 'Idle', priority: 1 },
    ])
    expect(started).toEqual([])
  })

  it('starts nothing while the policy holds, and still answers the library', async () => {
    const { manager, started } = idleManager()
    installIdle(manager, { ...DEFAULT_MOTION_POLICY, idle: 'hold' })

    // `Promise.resolve(false)` is the library's own "nothing started" answer, so its state machine stays consistent.
    expect(await manager.startRandomMotion!('Idle', 1)).toBe(false)
    expect(started).toEqual([])
  })

  it('plays the motion a pool names instead of a random one from the idle group', async () => {
    const { manager, started } = idleManager()
    installIdle(manager, {
      ...DEFAULT_MOTION_POLICY,
      idleKeys: ['Wave#2'],
    })

    expect(await manager.startRandomMotion!('Idle', 1)).toBe(true)

    expect(started).toEqual([
      { group: 'Wave', index: 2, priority: 1 },
    ])
  })

  it('walks a sequential pool across idle turns, wrapping instead of stopping', async () => {
    const { manager, started } = idleManager()
    installIdle(manager, {
      ...DEFAULT_MOTION_POLICY,
      idleKeys: ['Idle#1', 'Wave#0'],
      order: 'sequential',
    })

    await manager.startRandomMotion!('Idle', 1)
    await manager.startRandomMotion!('Idle', 1)
    await manager.startRandomMotion!('Idle', 1)

    expect(started.map(call => `${call.group}#${call.index}`)).toEqual(['Idle#1', 'Wave#0', 'Idle#1'])
  })

  it('falls back to the model\'s idle group and skips a motion that failed to load', async () => {
    const { manager, started } = idleManager({
      definitions: {
        Idle: [{}, {}, {}],
      },
      loaded: {
        Idle: [{}, null, {}],
      },
    })
    installIdle(manager, DEFAULT_MOTION_POLICY)

    await manager.startRandomMotion!('Idle', 1)
    await manager.startRandomMotion!('Idle', 1)

    // `Idle#1` is `null` (a motion file that did not parse); the library skips it and so must the policy.
    expect(started.map(call => call.index)).toEqual([0, 2])
  })

  it('delegates a random request that is not the library\'s own idle start', () => {
    const { manager, started, delegated } = idleManager()
    installIdle(manager, { ...DEFAULT_MOTION_POLICY, idle: 'hold' })

    void manager.startRandomMotion!('Idle', 2)

    expect(delegated).toEqual([
      { group: 'Idle', priority: 2 },
    ])
    expect(started).toEqual([])
  })

  it('restores the library\'s own random pick on uninstall', () => {
    const { manager, delegated } = idleManager()
    const original = manager.startRandomMotion
    const undo = installIdle(manager, DEFAULT_MOTION_POLICY)
    expect(manager.startRandomMotion).not.toBe(original)

    undo()
    expect(manager.startRandomMotion).toBe(original)
    void manager.startRandomMotion!('Idle', 1)
    expect(delegated).toEqual([
      { group: 'Idle', priority: 1 },
    ])
  })
})
