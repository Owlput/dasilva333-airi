/**
 * The ACT-token vocabulary: names, aliases, and what may be said in a marker.
 *
 * The Studio lets a user annotate every expression and animation, and an annotation's job is to survive the
 * marker grammar. `<|ACT:emotion="..."|>` terminates at the first `"`, and the whole marker is stripped of
 * anything containing `|`, so a name carrying either silently truncates or vanishes — the normalization here
 * removes those characters (and `<`, `>`, `\`, for the pairs) instead of refusing the name, because a user who
 * types `:3"` deserves `3`, not a lost edit.
 *
 * **VRM spells "wire name" differently per kind, and resolution keeps each item's stablest handle.** Expressions
 * are cued by their catalogue `key`. Clips registered by the view answer to BOTH their glTF name (what the label
 * was parsed from) and their `clip#N` key — so a cue is resolved to the `clip#N`, which no rename can move.
 * Custom VRMAs are registered by their record `name`, so an alias resolves to the name. A name that matches
 * nothing passes through untouched, where the view's own refusal (unknown expression, missing clip) reports it:
 * guessing here would cue the wrong thing.
 *
 * Resolution order is deliberately key-first at every step: `clip#N` is checked before labels before aliases, so
 * a Studio alias can never shadow what the file itself calls a clip, and a rename of one item cannot hijack a
 * cue aimed at another.
 */
import type { StoredVRM, StoredVRMA, StoredVRMAnimation, StoredVRMExpression } from './storage'

/** One annotated row of either catalogue. */
export type AnnotationKind = 'expression' | 'animation' | 'vrma'

/** The name budget inside a marker: long enough for `tilts head down`, short enough to keep prompts honest. */
export const CALL_NAME_MAX = 40

/** The note budget: a prompt line is read by a model every turn; a wall of prose is a prompt injection on yourself. */
export const NOTE_MAX = 240

/** Collapse to one line of ordinary spacing; the record stores what the UI displays. */
export function normalizeAnnotationText(raw: string, cap: number = NOTE_MAX): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, cap)
}

/**
 * Normalize a published token name: single-spaced, trimmed, capped, and stripped of every character that would
 * end or escape a marker (`"` `'` terminate the quoted value, `|` ends the marker, `<` `>` `\` confuse the pair
 * scan). The raw `key` is still what resolution reaches — this only guards the spelling that travels in text.
 */
export function normalizeTokenName(raw: string): string {
  const stripped = raw.replace(/["'|<>\\]/g, ' ')
  return normalizeAnnotationText(stripped, CALL_NAME_MAX)
}

/** The name an expression is published under: its alias when it has one, always its key otherwise. */
export function expressionTokenName(expression: StoredVRMExpression): string {
  return expression.callName ?? expression.key
}

/** The name a built-in clip is published under: its alias when it has one, else the file's own animation name. */
export function animationTokenName(animation: StoredVRMAnimation): string {
  return animation.callName ?? animation.label
}

/** The name a custom VRMA is published under: its alias when it has one, else the import-time file name. */
export function vrmaTokenName(vrma: StoredVRMA): string {
  return vrma.callName ?? vrma.name
}

/** What the Studio row and the prompt line show a custom VRMA: its label when set, the old `name (custom)` otherwise. */
export function vrmaDisplayName(vrma: StoredVRMA): string {
  return vrma.label ?? `${vrma.name} (custom)`
}

/**
 * Resolve a cue's expression name against the catalogue.
 *
 * The key answers first, then an alias; anything else passes through — the view knows preset names the record
 * never lists, and a name that reaches nothing fails as `unknown-key` exactly as it did before aliases existed.
 */
export function resolveExpressionKey(record: StoredVRM, name: string): string {
  const direct = record.expressions.find(expression => expression.key === name)
  if (direct)
    return direct.key
  const alias = record.expressions.find(expression => expression.callName !== undefined && expression.callName === name)
  return alias?.key ?? name
}

/**
 * Resolve a cue's motion name to the view's most stable handle for it: a clip's `clip#N` key, a VRMA's name.
 *
 * Checks the clip keys, then clip labels, then clip aliases, then VRMA names, then VRMA aliases. Resolving a
 * label to `clip#N` (rather than passing the label through) makes a later label edit harmless: the cue reaches
 * the same clip regardless of what its name currently is.
 */
export function resolveMotionKey(record: StoredVRM, custom: StoredVRMA[], name: string): string {
  const byKey = record.animations.find(animation => animation.key === name)
  if (byKey)
    return byKey.key
  const byLabel = record.animations.find(animation => animation.label === name)
  if (byLabel)
    return byLabel.key
  const byAlias = record.animations.find(animation => animation.callName !== undefined && animation.callName === name)
  if (byAlias)
    return byAlias.key
  const byVrmaName = custom.find(vrma => vrma.name === name)
  if (byVrmaName)
    return byVrmaName.name
  const byVrmaAlias = custom.find(vrma => vrma.callName !== undefined && vrma.callName === name)
  return byVrmaAlias?.name ?? name
}

/**
 * The catalogue name a proposed alias already belongs to, across the kind's namespace, or `undefined`.
 *
 * Expressions share one emotion namespace; clips and VRMAs share one motion namespace. The item being renamed
 * (`selfKey`) is excluded so keeping one's own alias is not a conflict. The raw `key` of any sibling counts:
 * the key answers resolution first, so claiming it as an alias would make the alias permanently unreachable.
 */
export function findAnnotationConflict(
  kind: AnnotationKind,
  selfKey: string,
  name: string,
  record: StoredVRM,
  custom: StoredVRMA[] = [],
): string | undefined {
  if (kind === 'expression') {
    for (const expression of record.expressions) {
      if (expression.key === selfKey)
        continue
      if (expression.key === name || expression.callName === name)
        return expression.key
    }
    return undefined
  }
  // Clips and VRMAs share the one motion namespace, so either kind of row must scan both lists.
  if (kind === 'animation' || kind === 'vrma') {
    for (const animation of record.animations) {
      if (animation.key === selfKey)
        continue
      if (animation.key === name || animation.label === name || animation.callName === name)
        return animation.key
    }
  }
  for (const vrma of custom) {
    if (vrma.vrmaId === selfKey)
      continue
    if (vrma.name === name || vrma.callName === name)
      return vrma.vrmaId
  }
  return undefined
}

/** The prompt-facing sentence for an entry: its own note, falling back to the human note. */
export function modelNote(entry: { promptNote?: string, description?: string }): string | undefined {
  return entry.promptNote ?? entry.description
}
