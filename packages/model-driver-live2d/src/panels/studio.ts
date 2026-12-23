/**
 * The Studio panel's annotation logic — DOM-free, so the Node suite runs it without Vue.
 *
 * An annotation is one catalogue item's whole vocabulary (see `../annotations`): the human-facing name and note,
 * the name the model quotes in a token, and the note the model reads. Edits land on the driver's own record — one
 * durable write per discrete field (P3-D28: the two-port split is for dragged knobs, and a text field commits on
 * blur, not per keystroke) — and then the model's prompts follow.
 *
 * The rename never touches `key`: old prompts, cards and transcripts quote it, and the key is how the renderer
 * finds the part. A `callName` only adds a published alias; resolution prefers the key (see
 * `resolveExpressionKey`), so both spellings always reach the same face.
 *
 * The prompt follow-through has one rule: **an authored prompt is the user's text, not ours to regenerate.** Each
 * stored prompt is compared against what the *old* record was generating; only when the two match is it still a
 * generated copy, and only that is rebuilt from the edited record. `publishLive2DPrompt` then bumps the version
 * only when the pair actually changed (P3-D13), so an edit no prompt line mentions — a human-only note, say — is
 * a quiet no-op rather than a version storm.
 */
import type { HostServices, ModelId } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { StoredLive2DModel } from '../storage'

import { findAnnotationConflict, normalizeAnnotationText, normalizeTokenName, NOTE_MAX } from '../annotations'
import { buildLive2DPrompt, publishLive2DPrompt, readStoredPrompt } from '../prompt'
import { readModelRecord, writeModelRecord } from '../storage'

/** The four fields a Studio row edits. A patch carries one at a time; `undefined` leaves a field untouched. */
export interface StudioAnnotationFields {
  /** Human-facing name. `''` keeps it for an expression (the type has no fallback) and clears it for a motion. */
  label?: string
  /** Human-facing note, Studio-only. `''` clears. */
  description?: string
  /** Published token name. `''`, or the item's own key, clears the alias. */
  callName?: string
  /** What the model reads beside the token; the prompt falls back to `description` when absent. `''` clears. */
  promptNote?: string
}

export interface StudioAnnotationPatch extends StudioAnnotationFields {
  kind: AnnotationKind
  /** The item's stable key: an expression's `Name`, a motion's `group#index`. */
  key: string
}

export type StudioAnnotationError = 'model-missing' | 'unknown-key' | 'call-name-conflict'

export type StudioAnnotationOutcome
  = | { ok: true, changed: boolean, record: StoredLive2DModel }
    | { ok: false, error: StudioAnnotationError, conflictKey?: string }

type AnnotationItem = StoredLive2DModel['expressions'][number] | StoredLive2DModel['motions'][number]

interface AppliedAnnotation {
  found: boolean
  changed: boolean
  /** Set when the normalized alias is already claimed by another item; nothing was applied. */
  conflictKey?: string
  record: StoredLive2DModel
}

/** Normalize a text field; the empty result means "cleared" (`undefined`), not "store empty". */
function noteField(raw: string): string | undefined {
  const value = normalizeAnnotationText(raw, NOTE_MAX)
  return value === ''
    ? undefined
    : value
}

/**
 * The record with one item's fields edited; pure, so the awkward cases are assertable.
 *
 * An expression's label is required by the type, so an empty label edit is an unfinished edit, not a rename: the
 * old label stands. A motion's label is optional, so clearing it returns the item to the file's own
 * `group #index`. A `callName` equal to the item's own key is no alias at all and is stored as absent.
 */
export function applyStudioAnnotation(record: StoredLive2DModel, patch: StudioAnnotationPatch): AppliedAnnotation {
  const isExpression = patch.kind === 'expression'
  const items: AnnotationItem[] = isExpression ? record.expressions : record.motions
  const index = items.findIndex(item => item.key === patch.key)
  if (index === -1)
    return { found: false, changed: false, record }
  const item = items[index] as AnnotationItem

  // Resolve the alias first: a conflict must refuse the *whole* patch, not silently drop one field.
  let callName: string | undefined | false = false
  if (patch.callName !== undefined) {
    const alias = normalizeTokenName(patch.callName)
    callName = alias === '' || alias === item.key
      ? undefined
      : alias
    if (callName !== undefined) {
      const conflict = findAnnotationConflict(record, patch.kind, item.key, callName)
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

  // The label field means "the human name", which the two item shapes spell differently: an expression always
  // has one; a motion's fallback is the display name, so its label stays absent unless the user typed one.
  const fields: Array<[keyof StudioAnnotationFields, string | undefined]> = []
  if (patch.label !== undefined) {
    const value = normalizeAnnotationText(patch.label)
    fields.push([
      'label',
      isExpression
        ? (value === ''
            ? item.label
            : value)
        : (value === ''
            ? undefined
            : value),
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
  if (callName !== false)
    fields.push(['callName', callName])

  const next: Partial<StoredLive2DModel['expressions'][number] & StoredLive2DModel['motions'][number]> = { ...item }
  let changed = false
  for (const [field, value] of fields) {
    if (item[field] === value)
      continue
    changed = true
    if (value === undefined)
      delete next[field]
    else
      next[field] = value
  }
  if (!changed)
    return { found: true, changed: false, record }

  if (isExpression) {
    const expressions = [...record.expressions]
    expressions[index] = next as StoredLive2DModel['expressions'][number]
    return {
      found: true,
      changed: true,
      record: { ...record, expressions },
    }
  }
  const motions = [...record.motions]
  motions[index] = next as StoredLive2DModel['motions'][number]
  return {
    found: true,
    changed: true,
    record: { ...record, motions },
  }
}

/**
 * Annotate one catalogue item and carry the change through the driver's own state.
 *
 * One durable write (the record), then the prompt reconciliation the header describes: per profile, a stored copy
 * still equal to what the old record generated is regenerated from the new one and published; a copy that
 * differs is authored text and is left alone. Returns the written record so the panel can show it without
 * re-reading.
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

  const generatedBefore = buildLive2DPrompt(record).text
  for (const profile of applied.record.profiles) {
    const stored = await readStoredPrompt(services.storage, modelId, profile.profileId)
    if (stored && stored.text !== generatedBefore)
      continue
    await publishLive2DPrompt({
      services,
      record: applied.record,
      profileId: profile.profileId,
      regenerate: true,
    })
  }

  return { ok: true, changed: true, record: applied.record }
}
