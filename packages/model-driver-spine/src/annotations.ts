/**
 * The token vocabulary rules (`Spine` flavour).
 *
 * Spine annotates through a **side map** instead of fields on the rows: `writeModelCatalogue` replaces
 * `animations` and `resolvedEmotions` with whatever the last-loaded variant's skeleton actually carries
 * (CapabilityDiscoveryMode.RUNTIME), and a user's names must outlive that rewrite. So the annotation entry for
 * a name lives in `record.emotionNotes` / `record.animationNotes`, keyed by the stable name, and everything
 * here reads through it.
 *
 * The marker-grammar rules and the resolution order are the live2d driver's: quotes, `|`, `<`, `>`, `\` can end
 * or escape a marker and are stripped from published names; the raw spelling wins first (an emotion key of the
 * nine, an animation name of the skeleton), aliases next, unknown names pass through for the view to refuse.
 * Motion cues also accept the emotion namespace, because a motion token naming an emotion has always played
 * the emotion animation here.
 */
import type { SpineAnnotationEntry, StoredSpine } from './storage'

import { EMOTION_KEYS } from './spine/animations'

/** One annotated row of either catalogue. */
export type AnnotationKind = 'emotion' | 'animation'

/** The name budget inside a marker: long enough for a phrase, short enough to keep prompts honest. */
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
 * scan). The raw name still answers resolution — this only guards the spelling that travels in text.
 */
export function normalizeTokenName(raw: string): string {
  const stripped = raw.replace(/["'|<>\\]/g, ' ')
  return normalizeAnnotationText(stripped, CALL_NAME_MAX)
}

/** One emotion's annotation entry, or none. */
export function emotionNote(record: StoredSpine, emotion: string): SpineAnnotationEntry | undefined {
  return record.emotionNotes?.[emotion]
}

/** One animation's annotation entry, or none. */
export function animationNote(record: StoredSpine, name: string): SpineAnnotationEntry | undefined {
  return record.animationNotes?.[name]
}

/** What the prompt line and the Studio show an emotion: its annotation label, else the driver's fixed table. */
export function emotionDisplayLabel(record: StoredSpine, emotion: string, fallback: string): string {
  return emotionNote(record, emotion)?.label ?? fallback
}

/** What the prompt line and the Studio show an animation: its annotation label, else the skeleton's own name. */
export function animationDisplayLabel(record: StoredSpine, name: string): string {
  return animationNote(record, name)?.label ?? name
}

/** The name an emotion token publishes with: its alias when annotated with one, else the emotion key. */
export function publishedEmotionName(record: StoredSpine, emotion: string): string {
  return emotionNote(record, emotion)?.callName ?? emotion
}

/** The name a motion token publishes with for an animation: its alias when annotated, else the skeleton name. */
export function publishedAnimationName(record: StoredSpine, name: string): string {
  return animationNote(record, name)?.callName ?? name
}

/** The prompt-facing sentence for an entry: its own note, falling back to the human note. */
export function modelNote(entry: SpineAnnotationEntry | undefined): string | undefined {
  return entry?.promptNote ?? entry?.description
}

/**
 * Resolve a cue's emotion name: keys of the nine first, then annotated aliases, unknown names through.
 *
 * The view fuzzy-maps emotion keys to animations itself; this function only undoes the Studio's aliasing, and
 * never guesses a face for a name the catalogue does not list.
 */
export function resolveEmotionKey(record: StoredSpine, name: string): string {
  if ((EMOTION_KEYS as string[]).includes(name))
    return name
  for (const [emotion, note] of Object.entries(record.emotionNotes ?? {})) {
    if (note?.callName === name)
      return emotion
  }
  return name
}

/**
 * Resolve a cue's motion name to the skeleton's own spelling: animation names and emotion keys answer first
 * (both play today), aliases map back to what they annotate, unknown names pass through for the view to refuse.
 */
export function resolveMotionName(record: StoredSpine, name: string): string {
  if (record.animations.some(animation => animation.name === name) || (EMOTION_KEYS as string[]).includes(name))
    return name
  for (const [animation, note] of Object.entries(record.animationNotes ?? {})) {
    if (note?.callName === name)
      return animation
  }
  for (const [emotion, note] of Object.entries(record.emotionNotes ?? {})) {
    if (note?.callName === name)
      return emotion
  }
  return name
}

/**
 * The catalogue name a proposed alias already answers to, or `undefined`.
 *
 * The nine emotion keys are reserved words for the emotion kind — an alias may not claim one, or resolution
 * would prefer the real key forever. Animations share their namespace with the emotion keys as well, because a
 * motion token naming an emotion has always been legal here.
 */
export function findAnnotationConflict(
  kind: AnnotationKind,
  selfKey: string,
  alias: string,
  record: StoredSpine,
): string | undefined {
  if (kind === 'emotion') {
    for (const emotion of EMOTION_KEYS) {
      if (emotion !== selfKey && emotion === alias)
        return emotion
    }
    for (const [emotion, note] of Object.entries(record.emotionNotes ?? {})) {
      if (emotion !== selfKey && note?.callName === alias)
        return emotion
    }
    return undefined
  }
  for (const animation of record.animations) {
    if (animation.name !== selfKey && animation.name === alias)
      return animation.name
  }
  for (const [animation, note] of Object.entries(record.animationNotes ?? {})) {
    if (animation !== selfKey && note?.callName === alias)
      return animation
  }
  for (const emotion of EMOTION_KEYS) {
    if (emotion !== selfKey && emotion === alias)
      return emotion
  }
  return undefined
}
