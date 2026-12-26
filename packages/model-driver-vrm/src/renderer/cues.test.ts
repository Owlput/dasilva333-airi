/**
 * The cue translation, against a fake `VRMRenderer`.
 *
 * This is the suite that pins the refusal vocabulary: which condition answers `renderer-not-ready`, which
 * answers `unknown-key`, which fails the whole send, and which slots echo `on-cue-rejected`. A fake renderer
 * — not a mock library — records exactly the calls the translation made, so the tests read as the contract's
 * sentences rather than as call-count bookkeeping.
 */
import type { Cue, CueEnvelope, CueRejection, OperationNonce, RendererMountHitArea, RendererMountPoint } from '@proj-airi/stage-renderer-sdk'

import type { VRMCapture, VRMLoadOutcome, VRMProfileOutcome, VRMRenderer, VRMRendererState } from './interface'

import { ContractFailureCode, CueKind, CueSource, GazeMode, RendererMountReadinessState, ResetScope } from '@proj-airi/stage-renderer-sdk'
import { describe, expect, it } from 'vitest'

import { applyCueEnvelope, DEFAULT_EXPRESSION_HOLD_MS } from './cues'

interface FakeOptions {
  readiness?: RendererMountReadinessState
  modelId?: string
  profileId?: string
  hasExpression?: (key: string) => boolean
  motionFinish?: (key: string, repeat?: number) => boolean
  loadOutcome?: VRMLoadOutcome
  loadSetsReady?: boolean
  profileOutcome?: VRMProfileOutcome
  gazeAccepts?: (mode: GazeMode) => boolean
  resetAccepts?: (scope: ResetScope) => boolean
  captureResult?: VRMCapture | null
}

interface FakeRenderer extends VRMRenderer {
  calls: Record<string, unknown[]>
  stateValue: VRMRendererState
}

function fakeRenderer(options: FakeOptions = {}): FakeRenderer {
  const calls: Record<string, unknown[]> = {
    load: [],
    expression: [],
    motion: [],
    profile: [],
    gaze: [],
    caption: [],
    reset: [],
    capture: [],
  }
  const stateValue: VRMRendererState = {
    readiness: options.readiness ?? RendererMountReadinessState.MODEL_LOADED,
    ...(options.modelId
      ? { modelId: options.modelId }
      : {}),
    ...(options.profileId
      ? { profileId: options.profileId }
      : {}),
  }
  return {
    calls,
    stateValue,
    state: () => stateValue,
    async load(model) {
      calls.load.push(model)
      const outcome = options.loadOutcome ?? { ok: true as const }
      if (outcome.ok && options.loadSetsReady !== false) {
        stateValue.readiness = RendererMountReadinessState.MODEL_LOADED
        stateValue.modelId = model.modelId
        if (model.profileId)
          stateValue.profileId = model.profileId
      }
      return outcome
    },
    async applyExpression(key, opts) {
      calls.expression.push({ key, opts })
      return options.hasExpression?.(key) ?? true
    },
    applySpeechMouth() {},
    async playMotion(key, repeat) {
      calls.motion.push({ key, repeat })
      return options.motionFinish?.(key, repeat) ?? true
    },
    async applyProfile(profileId, opts) {
      calls.profile.push({ profileId, opts })
      return options.profileOutcome ?? 'applied'
    },
    setGaze(mode, point) {
      calls.gaze.push({ mode, point })
      return options.gazeAccepts?.(mode) ?? true
    },
    setCaption(text) {
      calls.caption.push(text)
    },
    async reset(scope) {
      calls.reset.push(scope)
      return options.resetAccepts?.(scope) ?? true
    },
    async capture() {
      calls.capture.push(true)
      return options.captureResult === undefined
        ? {
            mime: 'image/png',
            data: new ArrayBuffer(8),
            width: 64,
            height: 48,
          }
        : options.captureResult
    },
    occupiesPoint: () => true,
    hitTest: (): RendererMountHitArea | null => null,
    stopAll: () => {},
    setVisible: () => {},
    setPaused: () => {},
    applyPointer: () => {},
    setPointerAt: () => {},
    dispose: () => {},
    onChange: () => () => {},
  }
}

let nextNonce = 1

function envelope(cues: Cue[], extra: Partial<CueEnvelope> = {}): CueEnvelope {
  return {
    cues,
    source: CueSource.HOST,
    override: true,
    nonce: nextNonce++ as OperationNonce,
    at: Date.now(),
    target: { modelDriverId: 'ai.moeru.airi.vrm' },
    ...extra,
  }
}

function rejectedReasons(ack: { results: Array<{ status: string, reason?: string }> }) {
  return ack.results.map(result => (result.status === 'rejected'
    ? result.reason
    : result.status))
}

describe('applyCueEnvelope: readiness gate', () => {
  it('refuses every non-load cue while no model is on screen', async () => {
    const renderer = fakeRenderer({ readiness: RendererMountReadinessState.UNMOUNTED })
    const rejections: Array<{ reason: CueRejection }> = []
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.EXPRESSION, key: 'happy' },
      { kind: CueKind.CAPTION, text: 'hi', utteranceId: 'utterance_1' },
      { kind: CueKind.GAZE, mode: GazeMode.POINTER },
    ]), {
      mountId: 'm1',
      onCueRejected: payload => rejections.push(payload),
    })

    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value.handled).toBe(false)
    expect(rejectedReasons(answer.value)).toEqual([
      'renderer-not-ready',
      'renderer-not-ready',
      'renderer-not-ready',
    ])
    expect(rejections).toHaveLength(3)
    // Nothing reached the renderer but the state read.
    expect(renderer.calls.caption).toHaveLength(0)
  })

  it('applies cues after a LOAD in the same envelope, in order', async () => {
    const renderer = fakeRenderer({ readiness: RendererMountReadinessState.MOUNTING })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.LOAD, modelId: 'model_1', profileId: 'p1' },
      { kind: CueKind.CAPTION, text: 'now I can speak', utteranceId: 'utterance_1' },
    ]), { mountId: 'm1' })

    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value.handled).toBe(true)
    expect(renderer.calls.load).toEqual([
      { modelId: 'model_1', profileId: 'p1' },
    ])
    expect(renderer.calls.caption).toEqual(['now I can speak'])
  })
})

describe('applyCueEnvelope: load failures', () => {
  for (const [code, expected] of [
    ['asset-missing', ContractFailureCode.ASSET_MISSING],
    ['profile-missing', ContractFailureCode.PROFILE_MISSING],
    ['internal', ContractFailureCode.INTERNAL],
  ] as const) {
    it(`turns a \`${code}\` load refusal into a failed send (${expected})`, async () => {
      const renderer = fakeRenderer({
        loadOutcome: {
          ok: false,
          refusal: { code, message: 'because' },
        },
      })
      const answer = await applyCueEnvelope(renderer, envelope([
        { kind: CueKind.LOAD, modelId: 'model_x' },
        { kind: CueKind.CAPTION, text: 'never runs', utteranceId: 'utterance_1' },
      ]), { mountId: 'm1' })
      expect(!answer.ok && answer.error.code).toBe(expected)
      expect(renderer.calls.caption).toHaveLength(0)
    })
  }
})

describe('applyCueEnvelope: expressions', () => {
  it('supplies the transient hold and forwards intensity', async () => {
    const renderer = fakeRenderer({
      hasExpression: key => key === 'happy',
    })
    await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.EXPRESSION, key: 'happy', value: 0.4 },
      { kind: CueKind.EXPRESSION, key: 'happy', resetAfterMs: 500 },
    ]), { mountId: 'm1' })
    expect(renderer.calls.expression).toEqual([
      {
        key: 'happy',
        opts: { intensity: 0.4, holdMs: DEFAULT_EXPRESSION_HOLD_MS },
      },
      {
        key: 'happy',
        opts: { holdMs: 500 },
      },
    ])
    expect(DEFAULT_EXPRESSION_HOLD_MS).toBe(2000)
  })

  it('refuses an unknown expression key per-slot', async () => {
    const renderer = fakeRenderer({
      hasExpression: () => false,
    })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.EXPRESSION, key: 'joy' },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unknown-key'])
  })
})

describe('applyCueEnvelope: motions', () => {
  it('echoes completion for a finished single play, and never for a loop', async () => {
    const finished: OperationNonce[] = []
    const okRenderer = fakeRenderer({
      motionFinish: () => true,
    })
    await applyCueEnvelope(okRenderer, envelope([
      { kind: CueKind.MOTION, key: 'Idle' },
    ], {}), {
      mountId: 'm1',
      onAnimationFinished: nonce => finished.push(nonce),
    })
    expect(finished).toHaveLength(1)

    // A looping motion resolves false when replaced — the slot still applied, and no echo.
    const loopRenderer = fakeRenderer({
      motionFinish: () => false,
    })
    const answer = await applyCueEnvelope(loopRenderer, envelope([
      { kind: CueKind.MOTION, key: 'Wave', repeat: 3 },
    ]), {
      mountId: 'm1',
      onAnimationFinished: () => finished.push(-1 as OperationNonce),
    })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value.handled).toBe(true)
    expect(finished).toHaveLength(1)
  })

  it('refuses an unknown single motion', async () => {
    const renderer = fakeRenderer({
      motionFinish: () => false,
    })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.MOTION, key: 'Dance' },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unknown-key'])
  })
})

describe('applyCueEnvelope: ACT', () => {
  it('performs the combined form and echoes completion once the motion reports it', async () => {
    const finished: OperationNonce[] = []
    const renderer = fakeRenderer({
      hasExpression: key => key === 'happy',
      motionFinish: () => true,
    })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy",motion="Idle",intensity=0.5,duration="2"|>' },
    ]), {
      mountId: 'm1',
      onAnimationFinished: nonce => finished.push(nonce),
    })

    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value.handled).toBe(true)
    expect(renderer.calls.expression).toEqual([
      {
        key: 'happy',
        opts: { intensity: 0.5, holdMs: 2000 },
      },
    ])
    expect(renderer.calls.motion).toEqual([
      { key: 'Idle', repeat: undefined },
    ])
    expect(finished).toHaveLength(1)
  })

  it('refuses when one action of a combined token cannot be performed', async () => {
    // Every action has to land: a half-performed token means the caller and the renderer disagree about it.
    const renderer = fakeRenderer({
      hasExpression: () => true,
      motionFinish: () => false, // no `repeat` in an ACT motion: false can only mean "unknown key"
    })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="happy",motion="Ghost"|>' },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unknown-key'])
  })

  it('refuses an unknown emotion or an unprojectable token with unknown-key', async () => {
    const renderer = fakeRenderer({
      hasExpression: () => false,
    })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.ACT, actToken: '<|ACT:emotion="joy"|>' },
      { kind: CueKind.ACT, actToken: 'just words' },
      { kind: CueKind.ACT, actToken: '<|ACT:face="happy"|>' },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unknown-key', 'unknown-key', 'unknown-key'])
  })
})

describe('applyCueEnvelope: profiles, gaze, reset, capture', () => {
  it('adopts for persistent cues and try-ons otherwise', async () => {
    const renderer = fakeRenderer({ modelId: 'model_1' })
    await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.PROFILE, profileId: 'p2' },
    ], { persistent: false }), { mountId: 'm1' })
    await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.PROFILE, profileId: 'p2' },
    ]), { mountId: 'm1' })
    expect(renderer.calls.profile).toEqual([
      {
        profileId: 'p2',
        opts: { adopt: false },
      },
      {
        profileId: 'p2',
        opts: { adopt: true },
      },
    ])
  })

  it('refuses a missing profile with unknown-key', async () => {
    const renderer = fakeRenderer({ modelId: 'model_1', profileOutcome: 'missing' })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.PROFILE, profileId: 'ghost' },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unknown-key'])
  })

  it('refuses unsupported gaze modes', async () => {
    const renderer = fakeRenderer({
      gazeAccepts: mode => mode !== GazeMode.TARGET,
    })
    const point: RendererMountPoint = { x: 0.5, y: 0.5 }
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.GAZE, mode: GazeMode.POINTER, point },
      { kind: CueKind.GAZE, mode: GazeMode.TARGET, point },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['resolved', 'unsupported-cue'])
    expect(renderer.calls.gaze[0]).toEqual({ mode: GazeMode.POINTER, point })
  })

  it('refuses PROFILE reset without an adopted profile', async () => {
    const renderer = fakeRenderer() // state has no profileId
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.RESET, scope: ResetScope.PROFILE },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unsupported-cue'])
    expect(renderer.calls.reset).toHaveLength(0)
  })

  it('resets when a profile is adopted, and honours the renderer\'s refusals', async () => {
    const renderer = fakeRenderer({ profileId: 'p1' })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.RESET, scope: ResetScope.PROFILE },
    ]), { mountId: 'm1' })
    expect(answer.ok && answer.value.handled).toBe(true)
    expect(renderer.calls.reset).toEqual([ResetScope.PROFILE])

    const refusing = fakeRenderer({
      profileId: 'p1',
      resetAccepts: () => false,
    })
    const refused = await applyCueEnvelope(refusing, envelope([
      { kind: CueKind.RESET, scope: ResetScope.VIEW },
    ]), { mountId: 'm1' })
    expect(refused.ok).toBe(true)
    if (refused.ok)
      expect(rejectedReasons(refused.value)).toEqual(['unsupported-cue'])
  })

  it('resolves capture with the frame shape', async () => {
    const renderer = fakeRenderer()
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.CAPTURE },
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    const outcome = answer.value.results[0]
    expect(outcome.status).toBe('resolved')
    if (outcome.status !== 'resolved')
      return
    expect(outcome.value).toMatchObject({
      kind: CueKind.CAPTURE,
      mime: 'image/png',
      width: 64,
      height: 48,
    })
  })

  it('fails the whole send when the view cannot produce a frame', async () => {
    const renderer = fakeRenderer({ captureResult: null })
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.CAPTURE },
    ]), { mountId: 'm1' })
    expect(!answer.ok && answer.error.code).toBe(ContractFailureCode.INTERNAL)
  })

  it('refuses a cue kind this driver never declared', async () => {
    const renderer = fakeRenderer()
    const answer = await applyCueEnvelope(renderer, envelope([
      { kind: CueKind.EFFECT } as Cue,
    ]), { mountId: 'm1' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(rejectedReasons(answer.value)).toEqual(['unsupported-cue'])
  })

  it('names the mount and the nonce in the ack', async () => {
    const renderer = fakeRenderer()
    const cue = envelope([
      { kind: CueKind.CAPTION, text: 'hi', utteranceId: 'utterance_1' },
    ])
    const answer = await applyCueEnvelope(renderer, cue, { mountId: 'mount-77' })
    expect(answer.ok).toBe(true)
    if (!answer.ok)
      return
    expect(answer.value.mountId).toBe('mount-77')
    expect(answer.value.nonce).toBe(cue.nonce)
    expect(answer.value.modelDriverId).toBe('ai.moeru.airi.vrm')
  })
})
