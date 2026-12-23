/**
 * The ACT token grammar, Spine verbs.
 *
 * Same shape as the other three drivers (`model-driver-{live2d,vrm,mmd}/src/act.ts`): `<|ACT:verb="value" …|>`
 * with quoted string values and bare numbers. Spine understands two verbs — `emotion` (mapped through the
 * animation table, fuzzy-resolved against the skeleton) and `motion` (any animation name on the skeleton).
 * There is no `costume`/`outfit` verb here on purpose: skins are prompt text, not a cue, until the wardrobe
 * cue vocabulary lands host-side. Anything else in a token is dropped, and a token with an unquoted value is
 * refused whole — the same conservative rule that keeps a malformed token from half-acting.
 */

export type EmotionKey = 'happy' | 'sad' | 'angry' | 'think' | 'surprised' | 'awkward' | 'question' | 'curious' | 'neutral'

export interface SpineActAction {
  kind: 'emotion' | 'motion'
  key: string
  intensity?: number
  durationMs?: number
}

export interface SpineActParse {
  actions: SpineActAction[]
}

const TOKEN_RE = /^<\|ACT:([\s\S]*)\|>$/
const PAIR_RE = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([+-]?\d+(?:\.\d+)?))/g

/**
 * Parse one ACT token. Returns `undefined` when the token is not shaped like one at all, or when any
 * recognized* verb is unquoted (refuse-whole, never half-act). Bare `emotion=`/`duration=` modifiers apply
 * to the actions in the token; unknown verbs are ignored silently — the prompt may carry another driver's.
 */
export function parseSpineActToken(token: string): SpineActParse | undefined {
  const inner = token.match(TOKEN_RE)?.[1]
  if (inner === undefined)
    return undefined

  const actions: SpineActAction[] = []
  const seen = new Set<string>()
  let verb: string | undefined
  let quoted: string | undefined
  let bareValue: string | undefined
  let pending: { key: string, intensity?: number, durationMs?: number } | undefined

  const flush = () => {
    if (!verb)
      return
    if (verb === 'emotion' || verb === 'motion') {
      const key = quoted ?? (bareValue && !pending
        ? bareValue
        : undefined)
      // Emotion/motion values must be quoted strings; a bare one is only acceptable when it is a plain word.
      if (key !== undefined && key.trim() !== '' && !seen.has(`${verb}:${key}`)) {
        seen.add(`${verb}:${key}`)
        // Keys the token never carried stay absent, not `undefined`-present: a stored or forwarded parse must
        // not grow modifier members that mean "unset" — the cue layer treats absent as "use the default".
        const action: SpineActAction = {
          kind: verb,
          key: key.trim(),
        }
        if (pending?.intensity !== undefined)
          action.intensity = pending.intensity
        if (pending?.durationMs !== undefined)
          action.durationMs = pending.durationMs
        actions.push(action)
      }
    }
    verb = undefined
    quoted = undefined
    bareValue = undefined
    pending = undefined
  }

  let match: RegExpExecArray | null
  while ((match = PAIR_RE.exec(inner)) !== null) {
    const [, key, dq, sq, num] = match
    if (key === 'intensity') {
      const value = Number(num ?? dq ?? sq)
      pending = {
        key: '',
        intensity: Number.isFinite(value)
          ? Math.min(Math.max(value, 0), 1)
          : undefined,
        durationMs: pending?.durationMs,
      }
      continue
    }
    if (key === 'duration') {
      const value = Number(num ?? dq ?? sq)
      pending = {
        key: '',
        durationMs: Number.isFinite(value) && value >= 0
          ? Math.round(value * 1000)
          : undefined,
        intensity: pending?.intensity,
      }
      continue
    }
    if (key === 'emotion' || key === 'motion') {
      flush()
      verb = key
      quoted = dq ?? sq
      bareValue = num
      continue
    }
    // Unknown verb (costume, expression, …): opened like a real one so `flush` runs at the next pair and
    // consumes any modifier typed after it — otherwise an intensity meant for the dropped verb would bind to
    // the *following* action and half-act.
    flush()
    verb = 'unknown'
  }
  flush()

  if (actions.length === 0)
    return undefined

  return { actions }
}
