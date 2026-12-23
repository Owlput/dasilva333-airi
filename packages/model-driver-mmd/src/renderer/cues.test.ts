/**
 * The cue layer over a fake `MMDRenderer` — the refusal vocabulary, in the driver's own test.
 *
 * Everything here is the half of the contract the mount cannot check for itself: which slot gets which reason,
 * which failures kill the whole send (LOAD, CAPTURE) instead of refusing a slot, when a completion echoes and
 * when it must not (loops never do), and that undeclared kinds — CAPTION above all — are refused rather than
 * quietly applied. The view's real behavior is Three's problem; the *answers* are this module's, and the host
 * routes on nothing else.
 */
import type { CueEnvelope, CueResult } from '@proj-airi/stage-renderer-sdk'

import type { MMDRenderer } from './interface'

import {
  ContractFailureCode,
  CueKind,
  CueRejection,
  CueSource,
  GazeMode,
  RendererMountReadinessState as Readiness,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { MMD_DRIVER_ID } from '../manifest'
import { applyCueEnvelope, DEFAULT_EXPRESSION_HOLD_MS } from './cues'

interface Calls {
  load: Array<{ modelId: string, profileId?: string }>
  expressions: Array<{ key: string, options: Record<string, unknown> }>
  profiles: Array<{ profileId: string, adopt: boolean }>
  motions: Array<{ key: string, repeat?: number }>
  gaze: Array<{ mode: string, point?: { x: number, y: number } }>
  resets: string[]
}

interface Fixture {
  renderer: MMDRenderer
  calls: Calls
  rejected: Array<{ nonce: number, index: number, kind: CueKind, reason: CueRejection }>
  finished: number[]
}

function fixture(overrides: Partial<MMDRenderer> = {}): Fixture {
  const calls: Calls = {
    load: [],
    expressions: [],
    profiles: [],
    motions: [],
    gaze: [],
    resets: [],
  }
  const rejected: Fixture['rejected'] = []
  const finished: number[] = []
  const renderer = {
    state: () => ({ readiness: Readiness.MODEL_LOADED, modelId: 'model_1', profileId: 'profile_1' }),
    async load(request: { modelId: string, profileId?: string }) {
      calls.load.push(request)
      return { ok: true, value: undefined }
    },
    async applyExpression(key: string, options: Record<string, unknown>) {
      calls.expressions.push({ key, options })
      return key !== 'ghost-face'
    },
    async applyProfile(profileId: string, options: { adopt?: boolean }) {
      calls.profiles.push({ profileId, adopt: options.adopt !== false })
      return profileId === 'profile_1' || profileId === 'profile_2'
        ? 'applied' as const
        : 'unknown' as const
    },
    async playMotion(key: string, repeat?: number) {
      calls.motions.push({ key, repeat })
      // The convention under test: a loop resolves false, a finished one-shot true, unknown names false.
      if (key === 'ghost-motion')
        return false
      return repeat === undefined || repeat === 1
    },
    setGaze(mode: string, point?: { x: number, y: number }) {
      calls.gaze.push({ mode, point })
      return mode !== 'poi'
    },
    async reset(scope: string) {
      calls.resets.push(scope)
      return scope !== 'session'
    },
    async capture() {
      return { dataUrl: 'data:,frame', width: 100, height: 100 }
    },
    ...overrides,
  } as unknown as MMDRenderer
  return { renderer, calls, rejected, finished }
}

function send(fixture: Fixture, cues: CueEnvelope['cues'], extra: Partial<CueEnvelope> = {}) {
  return applyCueEnvelope(fixture.renderer, {
    cues,
    source: CueSource.HOST,
    override: true,
    nonce: 7,
    at: Date.now(),
    target: { modelDriverId: MMD_DRIVER_ID },
    ...extra,
  } as CueEnvelope, {
    mountId: 'mount_1',
    onCueRejected: payload => fixture.rejected.push(payload),
    onAnimationFinished: nonce => fixture.finished.push(nonce),
  })
}

const statusOf = (results: Array<{ status: string }>) => results.map(result => result.status)

describe('readiness gating', () => {
  it('refuses every non-LOAD slot before a model exists and reports each to the observer', async () => {
    const f = fixture({
      state: () => ({ readiness: Readiness.READY_FOR_MODEL }),
    } as Partial<MMDRenderer> as MMDRenderer)
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'smile' },
      { kind: CueKind.MOTION, key: 'wave' },
    ])
    expect(answer.ok && statusOf(answer.value.results)).toEqual(['rejected', 'rejected'])
    expect(answer.ok && answer.value.results.every(result => result.status === 'rejected' && result.reason === CueRejection.RENDERER_NOT_READY)).toBe(true)
    expect(f.rejected.map(entry => entry.index)).toEqual([0, 1])
    expect(f.calls.expressions).toHaveLength(0)
  })

  it('a LOAD in the same envelope unlocks the slots after it', async () => {
    let ready = false
    const f = fixture({
      state: () => ({
        readiness: ready ? Readiness.MODEL_LOADED : Readiness.READY_FOR_MODEL,
        modelId: 'model_1',
        profileId: 'profile_1',
      }),
      async load() {
        ready = true
        return { ok: true, value: undefined }
      },
    })
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'smile' },
      { kind: CueKind.LOAD, modelId: 'model_1' },
      { kind: CueKind.EXPRESSION, key: 'sad' },
    ])
    expect(answer.ok && statusOf(answer.value.results)).toEqual(['rejected', 'resolved', 'resolved'])
  })

  it('a failed LOAD fails the whole send with the mapped code, no ack', async () => {
    for (const [code, expected] of [
      ['asset-missing', ContractFailureCode.ASSET_MISSING],
      ['profile-missing', ContractFailureCode.PROFILE_MISSING],
      ['internal', ContractFailureCode.INTERNAL],
    ] as const) {
      const f = fixture({
        async load() {
          return {
            ok: false,
            refusal: { code, message: 'nope' },
          }
        },
      })
      const answer = await send(f, [
        { kind: CueKind.LOAD, modelId: 'gone' },
        { kind: CueKind.EXPRESSION, key: 'smile' },
      ])
      expect(!answer.ok && answer.error.code).toBe(expected)
    }
  })
})

describe('eXPRESSION', () => {
  it('applies with intensity and a default hold when the cue states none', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'smile' },
    ])
    expect(answer.ok && answer.value.results[0]?.status).toBe('resolved')
    expect(f.calls.expressions[0]?.options).toEqual({ holdMs: DEFAULT_EXPRESSION_HOLD_MS })
  })

  it('passes value and resetAfterMs through when stated', async () => {
    const f = fixture()
    await send(f, [
      {
        kind: CueKind.EXPRESSION,
        key: 'sad',
        value: 0.5,
        resetAfterMs: 500,
      },
    ])
    expect(f.calls.expressions[0]?.options).toEqual({ intensity: 0.5, holdMs: 500 })
  })

  it('refuses a key the model cannot draw as unknown-key', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'ghost-face' },
    ])
    expect(answer.ok && answer.value.results[0]?.status).toBe('rejected')
    expect(answer.ok && answer.value.results[0]?.status === 'rejected' && answer.value.results[0].reason).toBe(CueRejection.UNKNOWN_KEY)
    expect(f.rejected[0]?.kind).toBe(CueKind.EXPRESSION)
  })
})

describe('mOTION', () => {
  it('echoes the transaction nonce when a one-shot finished', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.MOTION, key: 'wave' },
    ])
    expect(answer.ok && answer.value.handled).toBe(true)
    expect(f.finished).toEqual([7])
  })

  it('a looping play resolves without ever echoing a completion', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.MOTION, key: 'idle-loop', repeat: 0 },
    ])
    expect(answer.ok && answer.value.results[0]?.status).toBe('resolved')
    expect(f.finished).toEqual([])
  })

  it('an unknown one-shot is unknown-key', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.MOTION, key: 'ghost-motion' },
    ])
    expect(answer.ok && answer.value.results[0]?.status === 'rejected'
      && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.UNKNOWN_KEY)
  })
})

describe('aCT', () => {
  it('applies a combined face+motion token and echoes when the motion finished', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy" motion="wave" intensity=0.8 duration=3|>' },
    ])
    expect(answer.ok && answer.value.handled).toBe(true)
    expect(f.calls.expressions[0]?.key).toBe('happy')
    expect(f.calls.expressions[0]?.options).toEqual({ intensity: 0.8, holdMs: 3000 })
    expect(f.calls.motions[0]?.key).toBe('wave')
    expect(f.finished).toEqual([7])
  })

  it('refuses when any action fails to land (all-or-nothing)', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="ghost-face" motion="wave"|>' },
    ])
    expect(answer.ok && answer.value.results[0]?.status === 'rejected'
      && (answer.value.results[0] as { message: string }).message).toContain('ghost-face')
    const other = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:motion="ghost-motion"|>' },
    ])
    expect(other.ok && other.value.results[0]?.status).toBe('rejected')
  })

  it('refuses an unprojectable token as unknown-key, naming it', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:costume="swimsuit"|>' },
    ])
    expect(answer.ok && answer.value.results[0]?.status === 'rejected'
      && (answer.value.results[0] as { message: string }).message).toContain('costume')
  })
})

describe('pROFILE', () => {
  it('adopts for persistent envelopes and try-ons for transient ones', async () => {
    const f = fixture()
    await send(f, [
      { kind: CueKind.PROFILE, profileId: 'profile_2' },
    ], { persistent: true })
    await send(f, [
      { kind: CueKind.PROFILE, profileId: 'profile_2' },
    ], { persistent: false })
    expect(f.calls.profiles.map(call => call.adopt)).toEqual([true, false])
  })

  it('refuses an unknown profile as unknown-key', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.PROFILE, profileId: 'nope' },
    ])
    expect(answer.ok && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.UNKNOWN_KEY)
  })

  it('refuses without a model (the state read is per slot, after a possible LOAD)', async () => {
    const f = fixture({
      state: () => ({ readiness: Readiness.MODEL_LOADED, profileId: 'profile_1' }),
    } as Partial<MMDRenderer> as MMDRenderer)
    const answer = await send(f, [
      { kind: CueKind.PROFILE, profileId: 'profile_1' },
    ])
    expect(answer.ok && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.NO_MODEL)
  })
})

describe('gAZE and RESET', () => {
  it('a mode the renderer declines is unsupported-cue', async () => {
    const f = fixture()
    const answer = await send(f, [
      {
        kind: CueKind.GAZE,
        mode: 'poi' as never,
        point: { x: 0, y: 0 },
      },
    ])
    expect(answer.ok && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.UNSUPPORTED_CUE)
    const supported = await send(f, [
      {
        kind: CueKind.GAZE,
        mode: GazeMode.TARGET,
        point: { x: 0.2, y: 0.1 },
      },
    ])
    expect(supported.ok && supported.value.results[0]?.status).toBe('resolved')
    expect(f.calls.gaze[1]?.point).toEqual({ x: 0.2, y: 0.1 })
  })

  it('profile-scope reset needs a shown profile', async () => {
    const f = fixture({
      state: () => ({ readiness: Readiness.MODEL_LOADED, modelId: 'model_1' }),
    } as Partial<MMDRenderer> as MMDRenderer)
    const answer = await send(f, [
      { kind: CueKind.RESET, scope: ResetScope.PROFILE },
    ])
    expect(answer.ok && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.UNSUPPORTED_CUE)
    expect(f.calls.resets).toEqual([])
  })

  it('a scope the renderer cannot perform is unsupported-cue', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.RESET, scope: 'session' as never },
    ])
    expect(answer.ok && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.UNSUPPORTED_CUE)
  })
})

describe('cAPTURE', () => {
  it('returns the frame in the slot value', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.CAPTURE },
    ])
    const slot = answer.ok ? answer.value.results[0] : undefined
    expect(slot?.status).toBe('resolved')
    expect(slot && slot.status === 'resolved'
      ? (slot.value as CueResult & { width: number }).width
      : 0).toBe(100)
  })

  it('a null capture fails the whole send as internal (no half-frame acks)', async () => {
    const f = fixture({
      async capture() { return null },
    } as Partial<MMDRenderer> as MMDRenderer)
    const answer = await send(f, [
      { kind: CueKind.CAPTURE },
    ])
    expect(!answer.ok && answer.error.code).toBe(ContractFailureCode.INTERNAL)
  })
})

describe('undeclared kinds and the ack shape', () => {
  it('refuses CAPTION — MMD declares no text surface', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.CAPTION, text: 'hello', utteranceId: 'u1' },
    ])
    expect(answer.ok && answer.value.results[0]?.status === 'rejected'
      && (answer.value.results[0] as { reason: string }).reason).toBe(CueRejection.UNSUPPORTED_CUE)
    expect(answer.ok && answer.value.handled).toBe(false)
  })

  it('names the mount and every slot in the ack', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'smile' },
      { kind: CueKind.EXPRESSION, key: 'ghost-face' },
    ])
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value).toMatchObject({
      nonce: 7,
      modelDriverId: MMD_DRIVER_ID,
      mountId: 'mount_1',
      handled: false,
    })
    expect(answer.value.results).toHaveLength(2)
  })
})
