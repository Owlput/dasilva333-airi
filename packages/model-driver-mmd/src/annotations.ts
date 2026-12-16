/**
 * The token vocabulary rules (`MMD` flavour).
 *
 * MMD annotates through a **side map** keyed by the stable name — the same shape the Spine driver chose, for
 * the same reason with extra teeth: `morphs`/`resolvedSlots`/`motions` are rewritten by every mount, and a
 * motion name can also arrive from an independent VMD record, so an annotation bolted to a row has two ways to
 * go stale. `slotNotes` / `motionNotes` on the record answer for a name whichever view listed it.
 *
 * The marker-grammar rules and the resolution order are the other drivers': quotes and `| < > \` \` are
 * stripped from published names; a name the model already answers to wins first (a resolved slot, an emotion
 * name the renderer projects, a raw morph name, a registered VMD name), Studio aliases next, unknown names
 * pass through for the view to refuse.
 */
import type { MMDAnnotationEntry, StoredMMD, StoredMMDMotionRecord } from './storage'

import { EMOTION_NAMES } from './mmd/slots'

/** One annotated row of either catalogue. */
export type AnnotationKind = 'slot' | 'motion'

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

/** One slot's annotation entry, or none. */
export function slotNote(record: StoredMMD, slot: string): MMDAnnotationEntry | undefined {
  return record.slotNotes?.[slot]
}

/** One motion's annotation entry, keyed by the VMD name, or none. */
export function motionNote(record: StoredMMD, name: string): MMDAnnotationEntry | undefined {
  return record.motionNotes?.[name]
}

/** The name an emotion token publishes with: its alias when annotated with one, else the slot. */
export function publishedSlotName(record: StoredMMD, slot: string): string {
  return slotNote(record, slot)?.callName ?? slot
}

/** The name a motion token publishes with: its alias when annotated, else the VMD name. */
export function publishedMotionName(record: StoredMMD, name: string): string {
  return motionNote(record, name)?.callName ?? name
}

/** The prompt-facing sentence for an entry: its own note, falling back to the human note. */
export function modelNote(entry: MMDAnnotationEntry | undefined): string | undefined {
  return entry?.promptNote ?? entry?.description
}

/** Every motion name the catalogue currently answers to, from either view of the same shelf. */
export function motionNames(record: StoredMMD, custom: StoredMMDMotionRecord[]): string[] {
  const names = new Set(custom.map(motion => motion.name))
  for (const motion of record.motions ?? [])
    names.add(motion.label)
  return [...names]
}

/**
 * Resolve a cue's expression name: anything the renderer accepts today answers first (slots, emotion names,
 * raw morph spellings), then annotated aliases map back to the slot they annotate, unknown names through.
 */
export function resolveSlotKey(record: StoredMMD, name: string): string {
  if (record.resolvedSlots.includes(name) || (EMOTION_NAMES as string[]).includes(name) || record.morphs.some(morph => morph.name === name))
    return name
  for (const [slot, note] of Object.entries(record.slotNotes ?? {})) {
    if (note?.callName === name)
      return slot
  }
  return name
}

/**
 * Resolve a cue's motion name: a registered VMD answers first (the caller lists the names it knows — the
 * renderer's load-time set), an alias maps back to the name it annotates, and unknown names pass through for
 * the view to refuse — the Studio never guesses a clip.
 */
export function resolveMotionName(record: StoredMMD, names: Iterable<string>, name: string): string {
  for (const known of names) {
    if (known === name)
      return name
  }
  for (const [motion, note] of Object.entries(record.motionNotes ?? {})) {
    if (note?.callName === name)
      return motion
  }
  return name
}

/**
 * The catalogue name a proposed alias already answers to, or `undefined`.
 *
 * Slots keep the whole expression namespace — raw morph names and the projectable emotion names included,
 * because the renderer resolves all three and the real name wins there too. Motions scan every name either
 * VMD view lists.
 */
export function findAnnotationConflict(
  kind: AnnotationKind,
  selfKey: string,
  alias: string,
  record: StoredMMD,
  custom: StoredMMDMotionRecord[],
): string | undefined {
  if (kind === 'slot') {
    for (const slot of record.resolvedSlots) {
      if (slot !== selfKey && slot === alias)
        return slot
    }
    for (const [slot, note] of Object.entries(record.slotNotes ?? {})) {
      if (slot !== selfKey && note?.callName === alias)
        return slot
    }
    if ((EMOTION_NAMES as string[]).includes(alias))
      return alias
    if (record.morphs.some(morph => morph.name === alias))
      return alias
    return undefined
  }
  for (const name of motionNames(record, custom)) {
    if (name !== selfKey && name === alias)
      return name
  }
  for (const [motion, note] of Object.entries(record.motionNotes ?? {})) {
    if (motion !== selfKey && note?.callName === alias)
      return motion
  }
  return undefined
}
