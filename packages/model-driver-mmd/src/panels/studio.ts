/**
 * The Studio panel's annotation logic — DOM-free, so the Node suite runs it without Vue.
 *
 * The MMD shape of the Live2D/VRM/Spine design: annotations live in the record's **side maps**
 * (`slotNotes`/`motionNotes`, keyed by the stable name), because every mount rewrites the catalogue rows and
 * a motion name can also arrive from an independent VMD record. One write therefore always lands on the model
 * record — a VMD's own row keeps being about its bytes. Everything else is the same promise: an authored
 * prompt is the user's text and is never regenerated; a generated copy follows the rename, bumped only when
 * the text really changed (P3-D13).
 */
import type { HostServices, ModelId } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { MMDAnnotationEntry, StoredMMD, StoredMMDMotionRecord } from '../storage'

import { findAnnotationConflict, motionNames, normalizeAnnotationText, normalizeTokenName, NOTE_MAX } from '../annotations'
import { buildMMDPrompt, publishMMDPrompt, readStoredPrompt } from '../prompt'
import { listMotionRecords, readModelRecord, writeModelRecord } from '../storage'

/** The four fields a Studio row edits. A patch carries one at a time; `undefined` leaves a field untouched. */
export interface StudioAnnotationFields {
  /**
   * Human-facing name. `''` clears it: both vocabularies have fallback displays (the slot label table, the
   * VMD name with its `(custom)` mark), so an absent label is a state, not an error.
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
  /** The slot name, or the VMD name the token quotes. */
  key: string
}

export type StudioAnnotationError = 'model-missing' | 'unknown-key' | 'call-name-conflict'

export type StudioAnnotationOutcome
  = | { ok: true, changed: boolean, record: StoredMMD, custom: StoredMMDMotionRecord[] }
    | { ok: false, error: StudioAnnotationError, conflictKey?: string }

interface AppliedAnnotation {
  found: boolean
  changed: boolean
  conflictKey?: string
  record: StoredMMD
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
 * the map entirely. Slots may only be annotated once the face was read — an unresolved slot is not in the
 * prompt to begin with — and motions must be names either VMD view lists.
 */
export function applyStudioAnnotation(
  record: StoredMMD,
  custom: StoredMMDMotionRecord[],
  patch: StudioAnnotationPatch,
): AppliedAnnotation {
  const isSlot = patch.kind === 'slot'
  const found = isSlot
    ? record.resolvedSlots.includes(patch.key)
    : motionNames(record, custom).includes(patch.key)
  if (!found)
    return { found: false, changed: false, record }

  const notes: Record<string, MMDAnnotationEntry> = {
    ...(isSlot ? record.slotNotes : record.motionNotes),
  }
  const entry: MMDAnnotationEntry = { ...notes[patch.key] }

  if (patch.callName !== undefined) {
    const alias = normalizeTokenName(patch.callName)
    if (alias !== '' && alias !== patch.key) {
      const conflict = findAnnotationConflict(patch.kind, patch.key, alias, record, custom)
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
    record: isSlot
      ? { ...record, slotNotes: notes }
      : { ...record, motionNotes: notes },
  }
}

/**
 * Annotate one catalogue row and carry the change through the driver's own state.
 *
 * One durable write (the record), then the prompt reconciliation against the merged catalogue (the VMD
 * records included, so an alias published here is a name the prompt actually speaks): a stored copy still
 * equal to what the old record generated is rebuilt; a copy that differs is authored text, left alone.
 */
export async function commitStudioAnnotationEdit(
  services: Pick<HostServices, 'storage' | 'prompt'>,
  modelId: ModelId,
  patch: StudioAnnotationPatch,
): Promise<StudioAnnotationOutcome> {
  const record = await readModelRecord(services.storage, modelId)
  if (!record)
    return { ok: false, error: 'model-missing' }
  const custom = await listMotionRecords(services.storage, modelId)

  const applied = applyStudioAnnotation(record, custom, patch)
  if (!applied.found)
    return { ok: false, error: 'unknown-key' }
  if (applied.conflictKey !== undefined)
    return { ok: false, error: 'call-name-conflict', conflictKey: applied.conflictKey }
  if (!applied.changed) {
    return {
      ok: true,
      changed: false,
      record,
      custom,
    }
  }

  await writeModelRecord(services.storage, applied.record)

  const generatedBefore = buildMMDPrompt(record, custom).text
  for (const profile of applied.record.profiles) {
    const stored = await readStoredPrompt(services.storage, modelId, profile.profileId)
    if (stored && stored.text !== generatedBefore)
      continue
    await publishMMDPrompt({
      services,
      record: applied.record,
      profileId: profile.profileId,
      custom,
      regenerate: true,
    })
  }

  return {
    ok: true,
    changed: true,
    record: applied.record,
    custom,
  }
}
