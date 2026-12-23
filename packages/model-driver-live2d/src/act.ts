/**
 * Projecting one ACT token onto Live2D actions (RFC 0002 §9.8, plan D-10).
 *
 * The contract says the token travels verbatim and the renderer projects it: AIRI never learns what a token played, and
 * a caller that wants one specific unit uses `ExpressionCue`/`MotionCue` instead. So this module owns exactly one
 * thing — turning the token form this driver publishes (`prompt.ts`) back into the actions it names.
 *
 * The accepted form is the published one, `<|ACT:emotion="happy"|>` and `<|ACT:motion="Idle#0"|>`, plus the parameter
 * form AIRI's acting prompt documents and its marker parser already produces:
 *
 * ```text
 * <|ACT:emotion="happy",intensity="0.8",duration="3"|>
 * <|ACT:emotion="happy",motion="wave",duration="3"|>
 * ```
 *
 * A token names a *list* of pairs, and one token may name two actions (the combined form above). That is why the answer
 * is a list rather than one action: dropping the motion half of a combined token would perform it partially and report
 * it handled. `duration` is in seconds because that is the unit the token language and AIRI's own parser use; this module
 * converts it once, to the milliseconds the renderer holds for. `intensity` is a fraction and is normalized to `0..1`.
 *
 * A bare `emotion="happy"` is tolerated (a caller that stripped the pipes should not go silent); anything else — an
 * unknown verb, a keyless pair, a malformed marker — is reported as `unknown-key` rather than guessed at, because a
 * marker parser elsewhere could split the value differently.
 */
import { normalizeExpressionIntensity } from './live2d/expression'

/** One thing a token asks for. */
export interface Live2DActAction {
  kind: 'emotion' | 'motion'
  key: string
}

/** Everything one token names: its actions, and the two parameters that apply to them. */
export interface Live2DActToken {
  /** In the order the token names them. Never empty. */
  actions: Live2DActAction[]
  /** `0`..`1`, when the token carries one. */
  intensity?: number
  /** Milliseconds, converted from the token's seconds (`duration="3"` is three seconds). */
  durationMs?: number
}

const MARKER = /^\s*<\|ACT:([\s\S]*)\|>\s*$/
const BARE = /^\s*([a-z][\s\S]*)$/i

/**
 * One `key=value` pair: a quoted value (the documented form) or a bare one (`intensity=0.8`), which the fallback parser
 * in AIRI's own marker reader also accepts.
 */
const PAIR = /([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,;\s]+))/gi

function bodyOf(token: string): string | undefined {
  const marked = MARKER.exec(token)
  if (marked)
    return marked[1]
  const bare = BARE.exec(token)
  return bare?.[1]
}

/**
 * The actions one ACT token names, or `undefined` when this driver has no projection for it.
 *
 * Unknown *verbs* refuse the whole token. A token that asks for something this driver cannot perform (`dance="salsa"`,
 * `data-x="b"`) is not a token it may perform partially: the vendor space is the token's, and half of it being
 * unperformable means the caller and the renderer disagree about the language, not about one key.
 */
export function parseLive2DActToken(token: string): Live2DActToken | undefined {
  if (typeof token !== 'string')
    return undefined
  const body = bodyOf(token)
  if (!body)
    return undefined

  const actions: Live2DActAction[] = []
  let intensity: number | undefined
  let durationSeconds: number | undefined

  for (const match of body.matchAll(PAIR)) {
    const verb = match[1].toLowerCase()
    // `match[2]`/`match[3]` are the quoted forms; `match[4]` is the bare one.
    const quoted = match[2] ?? match[3]
    const value = quoted ?? match[4] ?? ''

    if (verb === 'emotion' || verb === 'motion') {
      // A key is quoted, always: `Tap Body#2` and `F01 (blush)` contain characters a bare value would cut in half, and an
      // unquoted verb is the malformed shape the bare-pair form has always refused.
      if (quoted === undefined)
        return undefined
      // One action per verb: a repeated verb is the same intent written twice, not two performances.
      if (value.length > 0 && !actions.some(action => action.kind === verb))
        actions.push({ kind: verb, key: value })
      continue
    }

    if (verb === 'intensity') {
      const parsed = Number.parseFloat(value)
      intensity = Number.isFinite(parsed)
        ? normalizeExpressionIntensity(parsed)
        : undefined
      continue
    }

    if (verb === 'duration') {
      const parsed = Number.parseFloat(value)
      // Seconds, and a negative one is a typo rather than an instruction to hold backwards.
      durationSeconds = Number.isFinite(parsed) && parsed >= 0
        ? parsed
        : undefined
      continue
    }

    // A verb this driver does not know: the token is not one it can perform, whole.
    return undefined
  }

  if (actions.length === 0)
    return undefined

  return {
    actions,
    ...(intensity === undefined
      ? {}
      : { intensity }),
    ...(durationSeconds === undefined
      ? {}
      : { durationMs: durationSeconds * 1000 }),
  }
}
