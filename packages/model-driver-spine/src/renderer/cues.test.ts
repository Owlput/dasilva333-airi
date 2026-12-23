/**
 * The cue layer over a fake `SpineRenderer` — the refusal vocabulary, in the driver's own test.
 *
 * Everything here is the half of the contract the mount cannot check for itself: which slot gets which
 * reason, which failures kill the whole send (LOAD, CAPTURE) instead of refusing a slot, when a completion
 * echoes and when it must not (loops never do), and that undeclared kinds — GAZE and CAPTION above all, the
 * two this driver deliberately does not speak — are refused rather than quietly applied.
 */
import type { CueEnvelope, CueResult } from '@proj-airi/stage-renderer-sdk'

import type { SpineRenderer } from './interface'

import {
  ContractFailureCode,
  CueKind,
  CueRejection,
  CueSource,
  RendererMountReadinessState as Readiness,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { SPINE_DRIVER_ID } from '../manifest'
import { applyCueEnvelope, DEFAULT_EXPRESSION_HOLD_MS } from './cues'

interface Calls {
  load: Array<{ modelId: string, profileId?: string }>
  expressions: Array<{ key: string, options: Record<string, unknown> }>
  profiles: Array<{ profileId: string, adopt: boolean }>
  motions: Array<{ key: string, repeat?: number }>
  resets: string[]
}

interface Fixture {
  renderer: SpineRenderer
  calls: Calls
  rejected: Array<{ nonce: number, index: number, kind: CueKind, reason: CueRejection }>
  finished: number[]
}

function fixture(overrides: Partial<SpineRenderer> = {}): Fixture {
  const calls: Calls = {
    load: [],
    expressions: [],
    profiles: [],
    motions: [],
    resets: [],
  }
  const rejected: Fixture['rejected'] = []
  const finished: number[] = []
  const renderer = {
    state: () => ({ readiness: Readiness.MODEL_LOADED, modelId: 'model_1', profileId: 'profile_1' }),
    async load(request: { modelId: string, profileId?: string }) {
      calls.load.push(request)
      return { ok: true }
    },
    async applyExpression(key: string, options: Record<string, unknown>) {
      calls.expressions.push({ key, options })
      return key !== 'ghost-face'
    },
    async applyProfile(profileId: string, options: { adopt?: boolean }) {
      calls.profiles.push({ profileId, adopt: options.adopt !== false })
      return profileId === 'profile_1' || profileId === 'profile_2'
        ? 'applied' as const
        : 'missing' as const
    },
    async playMotion(key: string, repeat?: number) {
      calls.motions.push({ key, repeat })
      // The convention under test: a loop resolves false, a finished one-shot true, unknown names false.
      if (key === 'ghost-motion')
        return false
      return repeat === undefined || repeat === 1
    },
    async reset(scope: string) {
      calls.resets.push(scope)
      return scope !== 'session'
    },
    async capture() {
      return {
        mime: 'image/png',
        data: new ArrayBuffer(4),
        width: 100,
        height: 80,
      }
    },
    occupiesPoint: () => true,
    hitTest: () => null,
    stopAll: () => {},
    setVisible: () => {},
    setPaused: () => {},
    async setSkin() {
      return true
    },
    async setVariant() {
      return true
    },
    catalogue: () => ({
      animations: [],
      skins: [],
      variants: [],
      resolvedEmotions: [],
    }),
    dispose: () => {},
    onChange: () => () => {},
    ...overrides,
  } as SpineRenderer
  return { renderer, calls, rejected, finished }
}

function send(f: Fixture, cues: CueEnvelope['cues'], extra: Partial<CueEnvelope> = {}) {
  return applyCueEnvelope(f.renderer, {
    cues,
    source: CueSource.HOST,
    override: true,
    nonce: 7,
    at: Date.now(),
    target: { modelDriverId: SPINE_DRIVER_ID },
    ...extra,
  } as CueEnvelope, {
    mountId: 'mount_1',
    onCueRejected: payload => f.rejected.push(payload),
    onAnimationFinished: nonce => f.finished.push(nonce),
  })
}

const statusOf = (results: Array<{ status: string }>) => results.map(result => result.status)
function reasonOf(answer: { ok: boolean, value?: { results: Array<{ status: string, reason?: string }> } }, index: number) {
  return answer.ok ? answer.value?.results[index] : undefined
}

describe('readiness gating', () => {
  it('refuses every non-LOAD slot before a model exists and reports each to the observer', async () => {
    const f = fixture({
      state: () => ({ readiness: Readiness.READY_FOR_MODEL }),
    })
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'happy' },
      { kind: CueKind.MOTION, key: 'wave' },
    ])
    expect(answer.ok && statusOf(answer.value.results)).toEqual(['rejected', 'rejected'])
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
        return { ok: true }
      },
    })
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'happy' },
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
        { kind: CueKind.EXPRESSION, key: 'happy' },
      ])
      expect(!answer.ok && answer.error.code).toBe(expected)
    }
  })
})

describe('eXPRESSION', () => {
  it('applies with a default hold when the cue states none', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'happy' },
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

  it('refuses a key the model cannot draw as an unknown key', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'ghost-face' },
    ])
    expect(reasonOf(answer as never, 0)?.reason).toBe(CueRejection.UNKNOWN_KEY)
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
    expect(reasonOf(answer as never, 0)?.reason).toBe(CueRejection.UNKNOWN_KEY)
  })
})

describe('aCT', () => {
  it('applies a combined face+motion token with per-action modifiers', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy" motion="wave" duration=3|>' },
    ])
    expect(answer.ok && answer.value.handled).toBe(true)
    expect(f.calls.expressions[0]?.key).toBe('happy')
    expect(f.calls.expressions[0]?.options).toEqual({ holdMs: DEFAULT_EXPRESSION_HOLD_MS })
    expect(f.calls.motions[0]?.key).toBe('wave')
    expect(f.finished).toEqual([7])
  })

  it('refuses when any action fails to land (all-or-nothing)', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="ghost-face" motion="wave"|>' },
    ])
    expect(answer.ok && (answer.value.results[0] as { message: string }).message).toContain('ghost-face')
    const other = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:motion="ghost-motion"|>' },
    ])
    expect(other.ok && other.value.results[0]?.status).toBe('rejected')
  })

  it('refuses an unprojectable token as an unknown key, naming it', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.ACT, actToken: '<|ACT:costume="swimsuit"|>' },
    ])
    expect(answer.ok && (answer.value.results[0] as { message: string }).message).toContain('costume')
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

  it('refuses an unknown profile as an unknown key', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.PROFILE, profileId: 'nope' },
    ])
    expect(reasonOf(answer as never, 0)?.reason).toBe(CueRejection.UNKNOWN_KEY)
  })

  it('refuses without a model (the state read is per slot, after a possible LOAD)', async () => {
    const f = fixture({
      state: () => ({ readiness: Readiness.MODEL_LOADED, profileId: 'profile_1' }),
    })
    const answer = await send(f, [
      { kind: CueKind.PROFILE, profileId: 'profile_1' },
    ])
    expect(reasonOf(answer as never, 0)?.reason).toBe(CueRejection.NO_MODEL)
  })
})

describe('rESET', () => {
  it('profile-scope reset needs a shown profile', async () => {
    const f = fixture({
      state: () => ({ readiness: Readiness.MODEL_LOADED, modelId: 'model_1' }),
    })
    const answer = await send(f, [
      { kind: CueKind.RESET, scope: ResetScope.PROFILE },
    ])
    expect(reasonOf(answer as never, 0)?.reason).toBe(CueRejection.UNSUPPORTED_CUE)
    expect(f.calls.resets).toEqual([])
  })

  it('a scope the renderer cannot perform is unsupported-cue', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.RESET, scope: 'session' as never },
    ])
    expect(reasonOf(answer as never, 0)?.reason).toBe(CueRejection.UNSUPPORTED_CUE)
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
    })
    const answer = await send(f, [
      { kind: CueKind.CAPTURE },
    ])
    expect(!answer.ok && answer.error.code).toBe(ContractFailureCode.INTERNAL)
  })
})

describe('undeclared kinds and the ack shape', () => {
  it('refuses GAZE and CAPTION — this driver declares neither', async () => {
    const f = fixture()
    const gaze = await send(f, [
      {
        kind: CueKind.GAZE,
        mode: 'target' as never,
        point: { x: 0, y: 0 },
      },
    ])
    expect(reasonOf(gaze as never, 0)?.reason).toBe(CueRejection.UNSUPPORTED_CUE)
    const caption = await send(f, [
      { kind: CueKind.CAPTION, text: 'hello', utteranceId: 'u1' },
    ])
    expect(reasonOf(caption as never, 0)?.reason).toBe(CueRejection.UNSUPPORTED_CUE)
    expect(f.calls.expressions).toHaveLength(0)
    expect(caption.ok && caption.value.handled).toBe(false)
  })

  it('names the mount and every slot in the ack', async () => {
    const f = fixture()
    const answer = await send(f, [
      { kind: CueKind.EXPRESSION, key: 'happy' },
      { kind: CueKind.EXPRESSION, key: 'ghost-face' },
    ])
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value).toMatchObject({
      nonce: 7,
      modelDriverId: SPINE_DRIVER_ID,
      mountId: 'mount_1',
      handled: false,
    })
    expect(answer.value.results).toHaveLength(2)
  })
})
