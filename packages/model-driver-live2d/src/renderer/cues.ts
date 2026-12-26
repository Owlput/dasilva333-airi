/**
 * Cue control: one envelope in, one acknowledgement out, translated onto `Live2DRenderer`.
 *
 * This is the *only* thing in the driver that knows what a `CueEnvelope` is. It is deliberately a free function over
 * the renderer interface rather than code inside the mount component, for two reasons that matter here:
 *
 *   - the mount becomes a frame (readiness, pointer stream, lifecycle) instead of a 600-line cue switch, so direct
 *     control and cue control cannot drift: they call the same members;
 *   - it is plain TypeScript over an interface, so the refusal vocabulary — `renderer-not-ready`, `unknown-key`,
 *     `unsupported-cue`, the per-slot outcomes, `handled` — is testable in a Node suite with a fake renderer, which is
 *     the half of this driver a component test could never reach (`renderer/cues.test.ts`).
 *
 * Rules kept from RFC 0002 §9.4 that are easy to get wrong:
 *
 *   - a **load that breaks is the whole send's error**, because nothing else in the envelope could apply to a model
 *     that is not there; every other cue is per-slot, so one unsupported key does not fail its neighbours;
 *   - a **refusal is not a failure**: the ack still resolves, with `rejected` in that slot;
 *   - a cue that arrives before a model is loaded is refused `renderer-not-ready`, never queued.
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

import type { ExpressionHoldOptions } from '../live2d/expression'
import type { Live2DLoadRefusal, Live2DRenderer } from './interface'

import { errorMessageFrom } from '@moeru/std'
import {
  ContractFailureCode,
  CueKind,
  CueRejection,
  RendererMountReadinessState as Readiness,
  ResetScope,
} from '@proj-airi/stage-renderer-sdk'

import { parseLive2DActToken } from '../act'
import { DEFAULT_EXPRESSION_HOLD_MS } from '../live2d/expression'
import { LIVE2D_DRIVER_ID } from '../manifest'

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
const LOAD_FAILURE_CODES: Record<Live2DLoadRefusal['code'], ContractFailureCode> = {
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
 * One helper for the two cue kinds that carry the pair — `ExpressionCue` as `value`/`resetAfterMs`, an ACT token as
 * `intensity`/`duration` — so the two cannot drift into different defaults. A hold that names no length gets the
 * driver's transient default: an expression a caller set and forgot would otherwise stay on the face for good.
 */
export function expressionOptions(intensity: number | undefined, durationMs: number | undefined): ExpressionHoldOptions {
  return {
    ...(intensity === undefined
      ? {}
      : { intensity }),
    durationMs: durationMs ?? DEFAULT_EXPRESSION_HOLD_MS,
  }
}

/**
 * Apply one envelope to one renderer.
 *
 * The renderer's state is read per slot rather than once: a `LOAD` earlier in the same envelope is what makes the cues
 * after it applicable, and an envelope that loads and then sets an expression must work in that order.
 */
export async function applyCueEnvelope(
  renderer: Live2DRenderer,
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

  const failLoad = (refusal: Live2DLoadRefusal): { ok: false, error: ContractFailure } => {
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
        // `value` is the intensity and `resetAfterMs` the hold, exactly as an ACT token's `intensity`/`duration` are.
        // A cue that names neither still gets a hold: an expression a caller sets and forgets would otherwise stay on the
        // face forever, where the legacy renderer returned to neutral on its own (`DEFAULT_EXPRESSION_HOLD_MS`).
        const applied = await renderer.applyExpression(cue.key, expressionOptions(cue.value, cue.resetAfterMs))
        if (applied)
          results.push(resolved(cue.kind))
        else
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, `No expression \`${cue.key}\``)
        break
      }

      case CueKind.MOTION: {
        try {
          const finished = await renderer.playMotion(cue.key, cue.repeat)
          results.push(resolved(cue.kind))
          // Completion echoes the transaction, not the motion name: two motions in flight must be distinguishable
          // (D-2). A motion that was replaced never reaches here, which is why this is emitted after the await.
          if (finished)
            hooks.onAnimationFinished?.(envelope.nonce)
        }
        catch (error) {
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, errorMessageFrom(error) ?? (String(error)))
        }
        break
      }

      case CueKind.ACT: {
        // The token travels verbatim and this driver projects it (RFC 0002 §9.8). An unprojectable token is refused
        // with `unknown-key` rather than guessed at: the vocabulary is the driver's, and the published list is what a
        // token was checked against.
        const act = parseLive2DActToken(cue.actToken)
        if (!act) {
          refuse(index, cue.kind, CueRejection.UNKNOWN_KEY, `\`${cue.actToken}\` is not an ACT token this driver can perform`)
          break
        }

        // One token may name a face and a motion (the documented combined form). Every action has to land for the slot to
        // count as performed: a caller told "handled" while the body never moved would have no way to tell.
        let failure: string | undefined
        let finished = false
        const options = expressionOptions(act.intensity, act.durationMs)

        for (const action of act.actions) {
          if (action.kind === 'emotion') {
            if (!await renderer.applyExpression(action.key, options) && failure === undefined)
              failure = `No expression \`${action.key}\``
            continue
          }

          try {
            // A motion finished; the nonce is the envelope's, not the motion's (D-2). A motion that was replaced never
            // reaches here, which is why this is recorded after the await.
            finished = await renderer.playMotion(action.key) || finished
          }
          catch (error) {
            failure ??= errorMessageFrom(error) ?? (String(error))
          }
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
          refuse(index, cue.kind, CueRejection.NO_MODEL, 'No Live2D model is loaded')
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

      case CueKind.GAZE: {
        const applied = renderer.setGaze(cue.mode, cue.point)
        if (applied)
          results.push(resolved(cue.kind))
        else
          refuse(index, cue.kind, CueRejection.UNSUPPORTED_CUE, `Gaze mode \`${cue.mode}\` is not supported`)
        break
      }

      case CueKind.CAPTION: {
        renderer.setCaption(cue.text)
        results.push(resolved(cue.kind))
        break
      }

      case CueKind.RESET: {
        if (cue.scope === ResetScope.PROFILE && !state.profileId) {
          refuse(index, cue.kind, CueRejection.UNSUPPORTED_CUE, 'This renderer shows no saved Live2D profile')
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
          return failLoad({ code: 'internal', message: 'The Live2D view could not capture a frame' })
        results.push({
          status: 'resolved',
          value: { kind: CueKind.CAPTURE, ...captured },
        })
        break
      }

      default: {
        refuse(index, cue.kind, CueRejection.UNSUPPORTED_CUE, `\`${cue.kind}\` is not declared by this driver`)
      }
    }
  }

  return {
    ok: true,
    value: {
      nonce: envelope.nonce,
      modelDriverId: LIVE2D_DRIVER_ID,
      mountId: hooks.mountId,
      results,
      // Every slot applied. `false` does not mean "nothing happened" (RFC §9.4), so it is reported as written.
      handled: results.every(outcome => outcome.status === 'resolved'),
    },
  }
}
