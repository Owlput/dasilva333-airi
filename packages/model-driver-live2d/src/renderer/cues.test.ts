/**
 * Cue control, against a fake renderer.
 *
 * The refusal vocabulary is the part of this driver no component test can reach: which failure fails the whole send,
 * which one is a per-slot refusal, when a motion echoes its transaction, and what `handled` means. A fake
 * `Live2DRenderer` is enough because the cue layer is plain TypeScript over that interface — which is the reason it is a
 * module beside the renderer instead of a switch inside the mount.
 *
 * No DOM, no Pixi, no Vue: `renderer/cues.ts` imports neither.
 */
import type { ContractResult, Cue, CueAck, CueEnvelope } from '@proj-airi/stage-renderer-sdk'

import type { ExpressionHoldOptions } from '../live2d/expression'
import type { Live2DCapture, Live2DLoadOutcome, Live2DProfileOutcome, Live2DRenderer, Live2DRendererState } from './interface'

import {
  ContractFailureCode,
  CueKind,
  CueRejection,
  CueSource,
  RendererMountReadinessState as Readiness,
  RendererMountPurpose,
  RendererMountSurfaceKind,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { DEFAULT_EXPRESSION_HOLD_MS } from '../live2d/expression'
import { LIVE2D_DRIVER_ID } from '../manifest'
import { applyCueEnvelope } from './cues'

const CAPTURE_FRAME: Live2DCapture = {
  mime: 'image/png',
  data: new ArrayBuffer(4),
  width: 2,
  height: 2,
}
const NONCE = 7

interface RendererOverrides {
  /** Default `true`: the fake starts with `model_1` loaded and `profile_1` adopted. */
  startLoaded?: boolean
  /** Whether the fake holds an adopted profile. A renderer that adopted none cannot restore one. */
  adoptProfile?: boolean
  /** What `load` answers. Default: succeeds and moves the fake to `model-loaded`. */
  loadResult?: Live2DLoadOutcome
  expression?: (key: string) => boolean
  motion?: (key: string) => boolean | Error
  profile?: (profileId: string, options?: { adopt?: boolean }) => Live2DProfileOutcome
  reset?: (scope: ResetScope) => boolean
  capture?: Live2DCapture | null
  gaze?: boolean
}

interface FakeRenderer {
  renderer: Live2DRenderer
  /** One entry per call, in order, so a test can assert what the cue layer asked for. */
  calls: string[]
  /** Each expression call with the hold the cue layer asked for — the half `calls` deliberately keeps out of the name. */
  expressions: Array<{ key: string, options?: ExpressionHoldOptions }>
  /** The `adopt` flag of each `applyProfile` call, which is how a try-on is told from an adoption. */
  adoptions: Array<boolean | undefined>
  /** The fake's live state; `state()` hands back a copy, so this is the only way to change it mid-test. */
  state: Live2DRendererState
}

function fakeRenderer(overrides: RendererOverrides = {}): FakeRenderer {
  const calls: string[] = []
  const expressions: Array<{ key: string, options?: ExpressionHoldOptions }> = []
  const adoptions: Array<boolean | undefined> = []
  const loaded = overrides.startLoaded ?? true
  const adopted = loaded && (overrides.adoptProfile ?? true)
  const state: Live2DRendererState = {
    readiness: loaded ? Readiness.MODEL_LOADED : Readiness.MODEL_ERROR,
    ...(loaded
      ? { modelId: 'model_1' }
      : {}),
    ...(adopted
      ? { profileId: 'profile_1' }
      : {}),
  }

  const renderer: Live2DRenderer = {
    state: () => ({ ...state }),

    async load(model) {
      calls.push(`load:${model.modelId}:${model.profileId ?? '-'}`)
      const outcome = overrides.loadResult ?? { ok: true }
      if (outcome.ok) {
        state.readiness = Readiness.MODEL_LOADED
        state.modelId = model.modelId
        if (model.profileId)
          state.profileId = model.profileId
      }
      else {
        state.readiness = Readiness.MODEL_ERROR
      }
      return outcome
    },

    async applyExpression(key, options) {
      calls.push(`expression:${key}`)
      expressions.push({
        key,
        ...(options === undefined
          ? {}
          : { options }),
      })
      return overrides.expression?.(key) ?? true
    },

    applySpeechMouth() {},

    async playMotion(key) {
      calls.push(`motion:${key}`)
      const answer = overrides.motion?.(key) ?? true
      if (answer instanceof Error)
        throw answer
      return answer
    },

    async applyProfile(profileId, options) {
      calls.push(`profile:${profileId}`)
      adoptions.push(options?.adopt)
      return overrides.profile?.(profileId, options) ?? 'applied'
    },

    setGaze(mode, point) {
      calls.push(`gaze:${mode}:${point
        ? `${point.x},${point.y}`
        : '-'}`)
      return overrides.gaze ?? true
    },

    setCaption(text) {
      calls.push(`caption:${text}`)
    },

    async reset(scope) {
      calls.push(`reset:${scope}`)
      return overrides.reset?.(scope) ?? true
    },

    async capture() {
      calls.push('capture')
      // `null` is a real answer ("the view could not capture"), so it must not fall through to the default.
      return overrides.capture === undefined
        ? CAPTURE_FRAME
        : overrides.capture
    },

    occupiesPoint: () => true,
    hitTest: () => null,
    stopAll: () => {},
    setVisible: () => {},
    setPaused: () => {},
    applyPointer: () => {},
    setPointerAt: () => {},
    dispose: () => {},
    onChange: () => () => {},
  }

  return {
    renderer,
    calls,
    expressions,
    adoptions,
    state,
  }
}

function envelope(cues: Cue[], options: { persistent?: boolean, nonce?: number } = {}): CueEnvelope {
  return {
    cues,
    source: CueSource.HOST,
    override: true,
    nonce: options.nonce ?? NONCE,
    at: 0,
    ...(options.persistent === undefined
      ? {}
      : { persistent: options.persistent }),
    target: {
      modelDriverId: LIVE2D_DRIVER_ID,
      surface: RendererMountSurfaceKind.PREVIEW,
      purpose: RendererMountPurpose.PREVIEW,
    },
  } as CueEnvelope
}

interface Observation {
  rejected: Array<{ nonce: number, index: number, kind: CueKind, reason: CueRejection }>
  finished: number[]
}

async function run(
  cues: Cue[],
  overrides: RendererOverrides = {},
  envelopeOptions: { persistent?: boolean } = {},
): Promise<FakeRenderer & Observation & { result: ContractResult<CueAck> }> {
  const fake = fakeRenderer(overrides)
  const observation: Observation = { rejected: [], finished: [] }
  const result = await applyCueEnvelope(fake.renderer, envelope(cues, envelopeOptions), {
    mountId: 'mount_1',
    onCueRejected: payload => observation.rejected.push(payload),
    onAnimationFinished: nonce => observation.finished.push(nonce),
  })
  return {
    ...fake,
    ...observation,
    result,
  }
}

function ackOf(result: ContractResult<CueAck>): CueAck {
  if (!result.ok)
    throw new Error(`expected an ack, got ${result.error.code}: ${result.error.message}`)
  return result.value
}

function failureOf(result: ContractResult<CueAck>) {
  if (result.ok)
    throw new Error('expected the send to fail')
  return result.error
}

describe('applyCueEnvelope', () => {
  it('names the transaction, the driver and the mount that answered', async () => {
    const { result } = await run([
      { kind: CueKind.CAPTION, text: 'hello', utteranceId: 'utt_1' },
    ])
    const ack = ackOf(result)
    expect(ack.nonce).toBe(NONCE)
    expect(ack.modelDriverId).toBe(LIVE2D_DRIVER_ID)
    expect(ack.mountId).toBe('mount_1')
  })

  it('fails the whole send when the model is not in driver storage', async () => {
    const { result, rejected } = await run(
      [
        { kind: CueKind.LOAD, modelId: 'model_2' },
      ],
      {
        loadResult: {
          ok: false,
          refusal: { code: 'asset-missing', message: 'no bytes' },
        },
      },
    )
    // A load that breaks is the send's error, not a per-slot refusal: nothing else in the envelope could apply to a
    // model that is not there (RFC §9.4).
    expect(failureOf(result).code).toBe(ContractFailureCode.ASSET_MISSING)
    expect(rejected).toHaveLength(0)
  })

  it('fails the send when the binding names a profile the model does not have', async () => {
    const { result } = await run(
      [
        { kind: CueKind.LOAD, modelId: 'model_2', profileId: 'profile_9' },
      ],
      {
        loadResult: {
          ok: false,
          refusal: { code: 'profile-missing', message: 'no profile' },
        },
      },
    )
    expect(failureOf(result).code).toBe(ContractFailureCode.PROFILE_MISSING)
  })

  it('refuses a cue before a model is loaded instead of queueing it', async () => {
    const { result, rejected, calls } = await run([
      { kind: CueKind.EXPRESSION, key: 'happy' },
    ], { startLoaded: false })
    const ack = ackOf(result)
    expect(ack.results).toEqual([
      { status: 'rejected', reason: CueRejection.RENDERER_NOT_READY, message: 'The renderer has no model loaded' },
    ])
    expect(ack.handled).toBe(false)
    expect(rejected).toEqual([
      {
        nonce: NONCE,
        index: 0,
        kind: CueKind.EXPRESSION,
        reason: CueRejection.RENDERER_NOT_READY,
      },
    ])
    expect(calls).toEqual([])
  })

  it('refuses one unsupported key without failing its neighbours', async () => {
    const { result, rejected } = await run(
      [
        { kind: CueKind.EXPRESSION, key: 'nope' },
        { kind: CueKind.CAPTION, text: 'still applied', utteranceId: 'utt_1' },
      ],
      {
        expression: () => false,
      },
    )
    const ack = ackOf(result)
    expect(ack.results[0]).toEqual({ status: 'rejected', reason: CueRejection.UNKNOWN_KEY, message: 'No expression `nope`' })
    expect(ack.results[1]).toEqual({
      status: 'resolved',
      value: { kind: CueKind.CAPTION },
    })
    expect(ack.handled).toBe(false)
    expect(rejected).toHaveLength(1)
  })

  it('echoes the transaction when a motion finishes, not the motion name', async () => {
    const { result, finished } = await run([
      { kind: CueKind.MOTION, key: 'Idle#0' },
    ])
    expect(ackOf(result).handled).toBe(true)
    expect(finished).toEqual([NONCE])
  })

  it('does not echo a transaction when a motion was replaced', async () => {
    const { result, finished } = await run([
      { kind: CueKind.MOTION, key: 'Idle#0' },
    ], {
      motion: () => false,
    })
    // A replaced motion never finishes, so the cue still resolves but no completion is reported (D-2).
    expect(ackOf(result).handled).toBe(true)
    expect(finished).toEqual([])
  })

  it('projects an ACT token onto an expression or a motion', async () => {
    const emotion = await run([
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy"|>' },
    ])
    expect(emotion.calls).toEqual(['expression:happy'])

    const motion = await run([
      { kind: CueKind.ACT, actToken: '<|ACT:motion="Idle#0"|>' },
    ])
    expect(motion.calls).toEqual(['motion:Idle#0'])
    expect(motion.finished).toEqual([NONCE])
  })

  it('refuses an ACT token this driver cannot project rather than guessing', async () => {
    const { result, rejected, calls } = await run([
      { kind: CueKind.ACT, actToken: '<|ACT:dance="salsa"|>' },
    ])
    expect(ackOf(result).results[0]).toEqual({
      status: 'rejected',
      reason: CueRejection.UNKNOWN_KEY,
      message: '`<|ACT:dance="salsa"|>` is not an ACT token this driver can perform',
    })
    expect(rejected).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it('carries an expression cue\'s intensity and hold onto the renderer', async () => {
    const { expressions } = await run([
      {
        kind: CueKind.EXPRESSION,
        key: 'happy',
        value: 0.4,
        resetAfterMs: 1200,
      },
    ])
    // The contract's `value`/`resetAfterMs` are the renderer's `intensity`/`durationMs`: one pair, two spellings.
    expect(expressions).toEqual([
      {
        key: 'happy',
        options: { intensity: 0.4, durationMs: 1200 },
      },
    ])
  })

  it('gives an expression that names no hold the transient default', async () => {
    const { expressions } = await run([
      { kind: CueKind.EXPRESSION, key: 'happy' },
    ])
    // A face a caller set and forgot must not stay on for the rest of the session, which is the legacy 2 s default.
    expect(expressions[0]?.options).toEqual({ durationMs: DEFAULT_EXPRESSION_HOLD_MS })
  })

  it('projects a token that carries intensity and duration', async () => {
    const { result, calls, expressions } = await run([
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="cheerful",intensity="0.8",duration="2.5"|>' },
    ])
    expect(ackOf(result).handled).toBe(true)
    expect(calls).toEqual(['expression:cheerful'])
    // `duration` is seconds in the token language, and milliseconds everywhere the renderer holds it.
    expect(expressions).toEqual([
      {
        key: 'cheerful',
        options: { intensity: 0.8, durationMs: 2500 },
      },
    ])
  })

  it('performs both actions of a combined token', async () => {
    const { result, calls, finished } = await run([
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy",motion="wave",duration="3"|>' },
    ])
    expect(ackOf(result).handled).toBe(true)
    expect(calls).toEqual(['expression:happy', 'motion:wave'])
    expect(finished).toEqual([NONCE])
  })

  it('refuses a combined token whose motion half this model does not have', async () => {
    const { result, calls, rejected } = await run(
      [
        { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy",motion="wave"|>' },
      ],
      {
        motion: () => new Error('No motion `wave`'),
      },
    )
    // The face was applied before the refusal: the slot reports the action that did not land, and the caller can see
    // from the message which half it was.
    expect(ackOf(result).results[0]).toEqual({
      status: 'rejected',
      reason: CueRejection.UNKNOWN_KEY,
      message: 'No motion `wave`',
    })
    expect(rejected).toHaveLength(1)
    expect(calls).toEqual(['expression:happy', 'motion:wave'])
  })

  it('adopts a persistent profile and only tries on a transient one', async () => {
    const persistent = await run([
      { kind: CueKind.PROFILE, profileId: 'profile_2' },
    ])
    expect(persistent.adoptions).toEqual([true])

    const tryOn = await run([
      { kind: CueKind.PROFILE, profileId: 'profile_2' },
    ], {}, { persistent: false })
    expect(tryOn.adoptions).toEqual([false])
  })

  it('refuses a profile reset on a renderer that adopted none', async () => {
    const { result, rejected, calls } = await run(
      [
        { kind: CueKind.RESET, scope: ResetScope.PROFILE },
      ],
      { adoptProfile: false },
    )
    expect(ackOf(result).results[0]).toEqual({
      status: 'rejected',
      reason: CueRejection.UNSUPPORTED_CUE,
      message: 'This renderer shows no saved Live2D profile',
    })
    expect(rejected).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it('re-applies the adopted profile on a profile reset', async () => {
    const { result, calls } = await run([
      { kind: CueKind.RESET, scope: ResetScope.PROFILE },
    ])
    expect(ackOf(result).handled).toBe(true)
    expect(calls).toEqual(['reset:profile'])
  })

  it('fails the send when a capture produced no frame', async () => {
    const { result } = await run([
      { kind: CueKind.CAPTURE },
    ], { capture: null })
    expect(failureOf(result).code).toBe(ContractFailureCode.INTERNAL)
  })

  it('carries the captured frame in the ack', async () => {
    const { result } = await run([
      { kind: CueKind.CAPTURE },
    ])
    expect(ackOf(result).results[0]).toEqual({
      status: 'resolved',
      value: { kind: CueKind.CAPTURE, ...CAPTURE_FRAME },
    })
  })

  it('applies a load and the cues after it in one envelope, in order', async () => {
    const { result, calls } = await run(
      [
        { kind: CueKind.LOAD, modelId: 'model_2', profileId: 'profile_1' },
        { kind: CueKind.EXPRESSION, key: 'happy' },
      ],
      { startLoaded: false },
    )
    // The state is read per slot, so the expression after the load sees `model-loaded` rather than the state at entry.
    expect(ackOf(result).handled).toBe(true)
    expect(calls).toEqual(['load:model_2:profile_1', 'expression:happy'])
  })
})
