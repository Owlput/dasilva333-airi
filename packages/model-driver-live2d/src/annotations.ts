/**
 * The token vocabulary: how an annotated name is normalized, published, and mapped back to a model part.
 *
 * An annotation gives one catalogue item up to four names, and each travels a different distance:
 *
 *   - `label` — the human-facing name, shown in the Studio, the picker, and the prompt's vocabulary line;
 *   - `description` — a human-facing note, Studio-only, never sent to the model;
 *   - `callName` — the name the model quotes inside an ACT token, replacing the raw `key` in *published* text
 *     only; the raw key stays valid forever, because old prompts, old cards and old authored transcripts quote
 *     it (see `resolveExpressionKey`);
 *   - `promptNote` — what the model reads beside the token, falling back to `description`.
 *
 * This module owns the invariants that make that safe to store. Display text is merely normalized; a **token
 * name is bounded by the marker grammar**: AIRI's parser delimits an ACT token with `<|ACT:` / `|>` and quotes
 * values with `"`, so a name containing any of those would truncate or break the token. Names that cannot
 * survive the marker are cleaned here once, at write time, so every reader (prompt generation, cue resolution,
 * the Studio's preview buttons) sees one shape.
 */
import type { StoredLive2DModel } from './storage'

import { expressionTokenName, motionTokenName } from './storage'

export type AnnotationKind = 'expression' | 'motion'

/** A token name sits inside a prompt line and a quoted marker; it is not an essay. */
export const CALL_NAME_MAX = 40
/** Notes appear in a prompt line; a long note belongs in the character prompt, not the vocabulary. */
export const NOTE_MAX = 240

/** Display text: collapse whitespace runs, trim, cap. Empty stays empty — callers treat it as "cleared". */
export function normalizeAnnotationText(raw: string, cap: number = NOTE_MAX): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, cap)
}

/**
 * A name that can live inside `<|ACT:emotion="…"|>`: strip the marker grammar and the characters JSON-in-a-
 * prompt would have to escape (`\` included, because it makes `\"` reachable), collapse, trim, cap.
 *
 * Stripping rather than refusing is deliberate: the Studio is editing live text, and a control that silently
 * does nothing on keystroke X reads as a broken input. What arrives in the record is always marker-safe.
 */
export function normalizeTokenName(raw: string): string {
  return normalizeAnnotationText(raw.replace(/["'|<>\\]/g, ' '), CALL_NAME_MAX)
}

/**
 * The key the live renderer should be handed for a cue addressed by `name`.
 *
 * Resolution order is a rule, not a detail: the **raw key wins** when it exists, so an alias can never shadow
 * an item's own identity, and a prompt authored before the alias was introduced keeps working. Only after that
 * does a matching `callName` map back to its key. An unknown name passes through untouched — the renderer's
 * own lookup makes the refusal, and this module has no business inventing one.
 */
export function resolveExpressionKey(record: StoredLive2DModel, name: string): string {
  if (record.expressions.some(expression => expression.key === name))
    return name
  const aliased = record.expressions.find(expression => expression.callName === name)
  return aliased?.key ?? name
}

/** The motion twin of `resolveExpressionKey`. */
export function resolveMotionKey(record: StoredLive2DModel, name: string): string {
  if (record.motions.some(motion => motion.key === name))
    return name
  const aliased = record.motions.find(motion => motion.callName === name)
  return aliased?.key ?? name
}

/**
 * The key of some *other* item that already answers to `callName`, or `undefined` when the name is free.
 *
 * A name is claimed three ways: as an item's own key (resolution prefers keys, so an alias could never reach
 * past it), or as another item's alias. Both are conflicts: two items answering one token would make the
 * published vocabulary ambiguous, and an ambiguous vocabulary is exactly what the ACT language forbids.
 */
export function findAnnotationConflict(
  record: StoredLive2DModel,
  kind: AnnotationKind,
  key: string,
  callName: string,
): string | undefined {
  const items: Array<{ key: string, callName?: string }>
    = kind === 'expression'
      ? record.expressions
      : record.motions
  for (const item of items) {
    if (item.key === key)
      continue
    if (item.key === callName || item.callName === callName)
      return item.key
  }
  return undefined
}

/**
 * The name published in a token for a cue name the user typed — used by the Studio to show what a cue
 * would* look like once saved. An unknown name keeps its own spelling; generation is forgiving, the
 * renderer is the authority.
 */
export function publishedExpressionName(record: StoredLive2DModel, name: string): string {
  const hit = record.expressions.find(expression => expression.key === name || expression.callName === name)
  return hit
    ? expressionTokenName(hit)
    : name
}

/** The motion twin of `publishedExpressionName`. */
export function publishedMotionName(record: StoredLive2DModel, name: string): string {
  const hit = record.motions.find(motion => motion.key === name || motion.callName === name)
  return hit
    ? motionTokenName(hit)
    : name
}

/** What the model reads beside a token: the prompt-facing note, falling back to the human note. */
export function modelNote(entry: { promptNote?: string, description?: string }): string | undefined {
  return entry.promptNote ?? entry.description
}
