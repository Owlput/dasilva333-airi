/**
 * Projecting one ACT token onto MMD actions (RFC 0002 §9.8, plan D-10).
 *
 * The contract says the token travels verbatim and the renderer projects it: AIRI never learns what a token
 * played. This module owns exactly one thing — turning the token form `prompt.ts` publishes
 * (`<|ACT:emotion="happy"|>`, `<|ACT:motion="wave.vmd"|>`) back into the actions it names. The accepted forms and
 * the refusal rules are the live2d and VRM drivers', deliberately: one ACT language across every driver, so a
 * character's acting prompt cannot name a token one format understands and another refuses for syntax reasons.
 *
 * `emotion` resolves against this model's expression vocabulary (the logical morph slots — names stable across
 * rigs, which is the entire point of the slot layer); `motion` against its registered clip list (custom VMD
 * names). Emotion *names* (happy/sad/…) are accepted too: `EMOTION_MORPHS` is driver-owned data, and an emotion
 * token is exactly what the legacy act bus fed this format.
 */

/** One thing a token asks for. */
export interface MMDActAction {
  kind: 'emotion' | 'motion'
  key: string
}

/** Everything one token names: its actions, and the two parameters that apply to them. */
export interface MMDActToken {
  /** In the order the token names them. Never empty. */
  actions: MMDActAction[]
  /** `0`..`1`, when the token carries one. */
  intensity?: number
  /** Milliseconds, converted from the token's seconds (`duration="3"` is three seconds). */
  durationMs?: number
}

const MARKER = /^\s*<\|ACT:([\s\S]*)\|>\s*$/
const BARE = /^\s*([a-z][\s\S]*)$/i

/**
 * One `key=value` pair: a quoted value (the documented form) or a bare one (`intensity=0.8`), which the fallback
 * parser in AIRI's own marker reader also accepts.
 */
const PAIR = /([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,;\s]+))/gi

function bodyOf(token: string): string | undefined {
  const marked = MARKER.exec(token)
  if (marked)
    return marked[1]
  const bare = BARE.exec(token)
  return bare?.[1]
}

/** An intensity is a fraction; below 0 means 0, above 1 means full, anything else is absent. */
export function normalizeIntensity(value: number): number {
  return Math.min(1, Math.max(0, value))
}

/**
 * The actions one ACT token names, or `undefined` when this driver has no projection for it.
 *
 * Unknown *verbs* refuse the whole token — the vendor space is the token's, and half of it being unperformable
 * means the caller and the renderer disagree about the language. Whether a named *key* exists is the renderer's
 * answer against the catalogue, not this parser's.
 */
export function parseMMDActToken(token: unknown): MMDActToken | undefined {
  if (typeof token !== 'string')
    return undefined
  const body = bodyOf(token)
  if (!body)
    return undefined

  const actions: MMDActAction[] = []
  let intensity: number | undefined
  let durationSeconds: number | undefined

  for (const match of body.matchAll(PAIR)) {
    const verb = match[1].toLowerCase()
    // `match[2]`/`match[3]` are the quoted forms; `match[4]` is the bare one.
    const quoted = match[2] ?? match[3]
    const value = quoted ?? match[4] ?? ''

    if (verb === 'emotion' || verb === 'motion') {
      // A key is quoted, always: `something_in_the_sky.vmd` is fine bare, but a display name may not be.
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
        ? normalizeIntensity(parsed)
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
