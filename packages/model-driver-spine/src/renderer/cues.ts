/**
 * Cue control: one envelope in, one acknowledgement out, translated onto `SpineRenderer`.
 *
 * The *only* thing in the driver that knows what a `CueEnvelope` is; rules and reasons are live2d's, recorded
 * in `packages/model-driver-live2d/src/renderer/cues.ts`, and the VRM/MMD mappings are nearly identical. What
 * differs for Spine is deliberate:
 *
 *   - **no GAZE case**: the manifest declares no `GAZE` cue (a skeleton has no eye convention to steer), so a
 *     gaze slot lands in the default branch and is refused `unsupported-cue` — refusing undeclared kinds is
 *     the point of the declared-cues list, not an oversight; same for CAPTION;
 *   - **expression keys are animations** (emotion mapping first, then fuzzy animation resolution), so
 *     `unknown-key` says "cannot draw";
 *   - a MOTION that loops resolves without ever echoing completion (a loop has none) — the legacy emotion
 *     track auto-reverting is not a cue completion either: only the one-shot this cue started echoes.
 */
import type {
  ContractFailure,
  ContractResult,
  CueAck,
  CueEnvelope,
  CueOutcome,
  CueResult,
  OperationNonce,
} from '@proj-airi/stage-renderer-sdk'

import type { SpineLoadRefusal, SpineRenderer } from './interface'

import {
  ContractFailureCode,
  CueKind,
  CueRejection,
  RendererMountReadinessState as Readiness,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'

import { parseSpineActToken } from '../act'
import { SPINE_DRIVER_ID } from '../manifest'

/**
 * How long an expression with no stated hold stays on the model.
 *
 * An emotion animation that completes reverts to idle by itself (legacy track-1 rule); a *held* one loops
 * until the hold expires. live2d's published default (P3-D39) is what the shared prompt language assumes.
 */
export const DEFAULT_EXPRESSION_HOLD_MS = 2000

/** What the cue layer needs from its caller to answer the host. */
export interface CueTranslationHooks {
  /** The mount this envelope was delivered to. The ack names it; the renderer does not know. */
  mountId: string
  /** One per-slot refusal, for a host that observes the stream (`MountHost` forwards it as an event). */
  onCueRejected?: (payload: { nonce: OperationNonce, index: number, kind: CueKind, reason: CueRejection }) => void
  /** A motion finished; the nonce is the envelope's, not the motion's (D-2). */
  onAnimationFinished?: (nonce: OperationNonce) => void
}

/** The driver's own refusal vocabulary, mapped onto the contract's. */
const LOAD_FAILURE_CODES: Record<SpineLoadRefusal['code'], ContractFailureCode> = {
  'asset-missing': ContractFailureCode.ASSET_MISSING,
  'profile-missing': ContractFailureCode.PROFILE_MISSING,
  'internal': ContractFailureCode.INTERNAL,
}

function rejected(reason: CueRejection, message: string): CueOutcome {
  return { status: 'rejected', reason, message }
}

function resolved(kind: Exclude<CueKind, CueKind.CAPTURE>): CueOutcome {
  // A union discriminant is not assignable to the contract's distributed `{ kind: K }` union, so the value is
  // narrowed once here rather than cast at each call site.
  return {
    status: 'resolved',
    value: { kind } as CueResult,
  }
}

/**
 * How a cue's expression is held, in the shape the renderer takes.
 *
 * One helper for the two cue kinds that carry the pair — `ExpressionCue` as `value`/`resetAfterMs`, an ACT
 * token as `intensity`/`duration` — so the two cannot drift into different defaults.
 */
export function expressionOptions(intensity: number | undefined, durationMs: number | undefined) {
  return {
    ...(intensity === undefined
      ? {}
      : { intensity }),
    holdMs: durationMs ?? DEFAULT_EXPRESSION_HOLD_MS,
  }
}

/** Whether a motion cue asks for a loop rather than one play. */
export function isLoopingMotion(repeat: number | undefined): boolean {
  return repeat !== undefined && repeat !== 1
}

/**
 * Apply one envelope to one renderer.
 *
 * The renderer's state is read per slot rather than once: a `LOAD` earlier in the same envelope is what makes
 * the cues after it applicable, and an envelope that loads and then sets an expression must work in that order.
 */
export async function applyCueEnvelope(
  renderer: SpineRenderer,
  envelope: CueEnvelope,
  hooks: CueTranslationHooks,
): Promise<ContractResult<CueAck>> {
  const results: CueOutcome[] = []

  /** Refuse one slot, and tell an observing host. */
  const refuse = (index: number, kind: CueKind, reason: CueRejection, message: string): void => {
    results.push(rejected(reason, message))
    hooks.onCueRejected?.({
      nonce: envelope.nonce,
      index,
      kind,
      reason,
    })
  }

  const failLoad = (refusal: SpineLoadRefusal): { ok: false, error: ContractFailure } => {
    const failure: ContractFailure = { code: LOAD_FAILURE_CODES[refusal.code], message: refusal.message }
    return { ok: false, error: failure }
  }

  for (let index = 0; index < envelope.cues.length; index += 1) {
    const cue = envelope.cues[index]

    if (cue.kind === CueKind.LOAD) {
      const outcome = await renderer.load({
        modelId: cue.modelId,
        ...(cue.profileId
          ? { profileId: cue.profileId }
          : {}),
      })
      if (!outcome.ok)
        return failLoad(outcome.refusal)
      results.push(resolved(CueKind.LOAD))
      continue
    }

    const state = renderer.state()
    if (state.readiness !== Readiness.MODEL_LOADED) {
      refuse(index, cue.kind, CueRejection.RENDERER_NOT_READY, 'The renderer has no model loaded')
      continue
    }

    switch (cue.kind) {
      case CueKind.EXPRESSION: {
        // `value` is the intensity and `resetAfterMs` the hold, exactly as an ACT token's are. A cue that
        // names neither still gets a hold: a pose a caller set and forgot would otherwise stay.
        const applied = await renderer.applyExpression(cue.key, expressionOptions(cue.value, cue.resetAfterMs))
        if (applied)
          results.push(resolved(cue.kind))
        else
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, `This model cannot draw \`${cue.key}\``)
        break
      }

      case CueKind.MOTION: {
        const loops = isLoopingMotion(cue.repeat)
        const finished = await renderer.playMotion(cue.key, cue.repeat)
        if (!finished && !loops) {
          // A single play that did not report finishing is an unknown key (a replacement cannot be the case:
          // nothing has been played since this await resolved). A looping cue resolves false by construction —
          // and never echoes a completion, because a loop has none.
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, `No motion \`${cue.key}\` for this model`)
          break
        }
        results.push(resolved(cue.kind))
        // Completion echoes the transaction, not the animation name (D-2).
        if (finished)
          hooks.onAnimationFinished?.(envelope.nonce)
        break
      }

      case CueKind.ACT: {
        // The token travels verbatim and this driver projects it (RFC 0002 §9.8). An unprojectable token is
        // refused with `unknown-key` rather than guessed at: the vocabulary is the driver's.
        const act = parseSpineActToken(cue.actToken)
        if (!act) {
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, `\`${cue.actToken}\` is not an ACT token this driver can perform`)
          break
        }

        // One token may name a face and a body move (the documented combined form). Every action has to land
        // for the slot to count as performed.
        let failure: string | undefined
        let finished = false

        for (const action of act.actions) {
          const perAction = expressionOptions(action.intensity, action.durationMs)
          if (action.kind === 'emotion') {
            if (!await renderer.applyExpression(action.key, perAction) && failure === undefined)
              failure = `This model cannot draw \`${action.key}\``
            continue
          }
          // A one-shot that finished resolves true; a replaced one resolves false, and this await is after the
          // replacement, so recording after it is honest (D-2).
          const performed = await renderer.playMotion(action.key)
          if (!performed && failure === undefined)
            failure = `No motion \`${action.key}\``
          else
            finished = finished || performed
        }

        if (failure !== undefined) {
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, failure)
          break
        }

        results.push(resolved(cue.kind))
        if (finished)
          hooks.onAnimationFinished?.(envelope.nonce)
        break
      }

      case CueKind.PROFILE: {
        if (!state.modelId) {
          refuse(index, cue.kind, CueRejection.NO_MODEL, 'No Spine model is loaded')
          break
        }
        // `persistent: false` is a try-on: applied now, but the adopted profile stays what a reset restores.
        const applied = await renderer.applyProfile(cue.profileId, { adopt: envelope.persistent !== false })
        if (applied === 'applied')
          results.push(resolved(cue.kind))
        else
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, `No profile \`${cue.profileId}\` for this model`)
        break
      }

      case CueKind.RESET: {
        if (cue.scope === ResetScope.PROFILE && !state.profileId) {
          refuse(index, cue.kind, CueRejection.UNSUPPORTED_CUE, 'This renderer shows no saved Spine profile')
          break
        }
        const applied = await renderer.reset(cue.scope)
        if (applied)
          results.push(resolved(cue.kind))
        else
          refuse(index, cue.kind, CueRejection.UNSUPPORTED_CUE, `Reset scope \`${cue.scope}\` is not supported`)
        break
      }

      case CueKind.CAPTURE: {
        const captured = await renderer.capture()
        if (!captured)
          return failLoad({ code: 'internal', message: 'The Spine view could not capture a frame' })
        results.push({
          status: 'resolved',
          value: { kind: CueKind.CAPTURE, ...captured },
        })
        break
      }

      default: {
        // GAZE and CAPTION land here: the Spine manifest does not declare them, and undeclared kinds are
        // refused. Refusing is the declared-cues list doing its job.
        refuse(index, cue.kind, CueRejection.UNSUPPORTED_CUE, `\`${cue.kind}\` is not declared by this driver`)
      }
    }
  }

  return {
    ok: true,
    value: {
      nonce: envelope.nonce,
      modelDriverId: SPINE_DRIVER_ID,
      mountId: hooks.mountId,
      results,
      // Every slot applied. `false` does not mean "nothing happened" (RFC §9.4), so it is reported as written.
      handled: results.every(outcome => outcome.status === 'resolved'),
    },
  }
}
