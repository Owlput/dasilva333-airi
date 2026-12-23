/**
 * The Studio panel's annotation logic — DOM-free, so the Node suite runs it without Vue.
 *
 * Spine's twist on the live2d/VRM design: annotations live in the record's **side maps**
 * (`emotionNotes`/`animationNotes`, keyed by the stable name) rather than on the catalogue rows, because the
 * rows are a runtime cache that every load rewrites (`writeModelCatalogue`). Everything else is the same
 * promise: an authored prompt is the user's text and is never regenerated; a generated copy follows the
 * rename, bumped only when the text really changed (P3-D13).
 */
import type { HostServices, ModelId } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { SpineAnnotationEntry, StoredSpine } from '../storage'

import { findAnnotationConflict, normalizeAnnotationText, normalizeTokenName, NOTE_MAX } from '../annotations'
import { buildSpinePrompt, publishSpinePrompt, readStoredPrompt } from '../prompt'
import { readModelRecord, writeModelRecord } from '../storage'

/** The four fields a Studio row edits. A patch carries one at a time; `undefined` leaves a field untouched. */
export interface StudioAnnotationFields {
  /**
   * Human-facing name. `''` clears it: unlike live2d, both Spine vocabularies have fallback displays
   * (the fixed emotion label table, the skeleton's own name), so an absent label is a state, not an error.
   */
  label?: string
  /** Human-facing note, Studio-only. `''` clears. */
  description?: string
  /** Published token name. `''`, or the item's own name, clears the alias. */
  callName?: string
  /** What the model reads beside the token; the prompt falls back to `description` when absent. `''` clears. */
  promptNote?: string
}

export interface StudioAnnotationPatch extends StudioAnnotationFields {
  kind: AnnotationKind
  /** The emotion key, or the skeleton's animation name. */
  key: string
}

export type StudioAnnotationError = 'model-missing' | 'unknown-key' | 'call-name-conflict'

export type StudioAnnotationOutcome
  = | { ok: true, changed: boolean, record: StoredSpine }
    | { ok: false, error: StudioAnnotationError, conflictKey?: string }

interface AppliedAnnotation {
  found: boolean
  changed: boolean
  conflictKey?: string
  record: StoredSpine
}

/** Normalize a text field; the empty result means "cleared" (`undefined`), not "store empty". */
function noteField(raw: string): string | undefined {
  const value = normalizeAnnotationText(raw, NOTE_MAX)
  return value === ''
    ? undefined
    : value
}

/**
 * The record with one side-map entry edited; pure, so the awkward cases are assertable.
 *
 * An alias equal to the item's own name is no alias and clears; an entry emptied of all fields disappears from
 * the map entirely, because stored empties are just drift waiting to confuse the next reader. Emotions may
 * only be annotated once the skeleton resolved them — an unresolved key is not in the prompt to begin with.
 */
export function applyStudioAnnotation(record: StoredSpine, patch: StudioAnnotationPatch): AppliedAnnotation {
  const isEmotion = patch.kind === 'emotion'
  const found = isEmotion
    ? record.resolvedEmotions.includes(patch.key)
    : record.animations.some(animation => animation.name === patch.key)
  if (!found)
    return { found: false, changed: false, record }

  const notes: Record<string, SpineAnnotationEntry> = {
    ...(isEmotion ? record.emotionNotes : record.animationNotes),
  }
  const entry: SpineAnnotationEntry = { ...notes[patch.key] }

  if (patch.callName !== undefined) {
    const alias = normalizeTokenName(patch.callName)
    if (alias !== '' && alias !== patch.key) {
      const conflict = findAnnotationConflict(patch.kind, patch.key, alias, record)
      if (conflict !== undefined) {
        return {
          found: true,
          changed: false,
          conflictKey: conflict,
          record,
        }
      }
    }
  }

  let changed = false
  const fields: Array<['label' | 'description' | 'callName' | 'promptNote', string | undefined]> = []
  if (patch.label !== undefined) {
    const value = normalizeAnnotationText(patch.label)
    fields.push([
      'label',
      value === ''
        ? undefined
        : value,
    ])
  }
  if (patch.description !== undefined) {
    fields.push([
      'description',
      noteField(patch.description),
    ])
  }
  if (patch.promptNote !== undefined) {
    fields.push([
      'promptNote',
      noteField(patch.promptNote),
    ])
  }
  if (patch.callName !== undefined) {
    const alias = normalizeTokenName(patch.callName)
    fields.push([
      'callName',
      alias === '' || alias === patch.key
        ? undefined
        : alias,
    ])
  }

  for (const [field, value] of fields) {
    if (entry[field] === value)
      continue
    changed = true
    if (value === undefined)
      delete entry[field]
    else
      entry[field] = value
  }
  if (!changed)
    return { found: true, changed: false, record }

  if (entry.label === undefined && entry.description === undefined && entry.callName === undefined && entry.promptNote === undefined)
    delete notes[patch.key]
  else
    notes[patch.key] = entry

  return {
    found: true,
    changed: true,
    record: isEmotion
      ? { ...record, emotionNotes: notes }
      : { ...record, animationNotes: notes },
  }
}

/**
 * Annotate one catalogue row and carry the change through the driver's own state.
 *
 * One durable write (the record), then the prompt reconciliation: per profile, a stored copy still equal to
 * what the old record generated is rebuilt from the new one; a copy that differs is authored text, left alone.
 */
export async function commitStudioAnnotationEdit(
  services: HostServices,
  modelId: ModelId,
  patch: StudioAnnotationPatch,
): Promise<StudioAnnotationOutcome> {
  const record = await readModelRecord(services.storage, modelId)
  if (!record)
    return { ok: false, error: 'model-missing' }

  const applied = applyStudioAnnotation(record, patch)
  if (!applied.found)
    return { ok: false, error: 'unknown-key' }
  if (applied.conflictKey !== undefined)
    return { ok: false, error: 'call-name-conflict', conflictKey: applied.conflictKey }
  if (!applied.changed)
    return { ok: true, changed: false, record }

  await writeModelRecord(services.storage, applied.record)

  const generatedBefore = buildSpinePrompt(record).text
  for (const profile of applied.record.profiles) {
    const stored = await readStoredPrompt(services.storage, modelId, profile.profileId)
    if (stored && stored.text !== generatedBefore)
      continue
    await publishSpinePrompt({
      services,
      record: applied.record,
      profileId: profile.profileId,
      regenerate: true,
    })
  }

  return { ok: true, changed: true, record: applied.record }
}
