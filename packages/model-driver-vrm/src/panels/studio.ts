/**
 * The Studio panel's annotation logic — DOM-free, so the Node suite runs it without Vue.
 *
 * An annotation is one catalogue item's whole vocabulary (see `../annotations`): the human-facing name and note,
 * the name the model quotes in a token, and the note the model reads. Edits land on the driver's own record — the
 * model record for expressions and clips, the VRMA's own record for custom animations — one durable write per
 * discrete field, and then the model's prompts follow.
 *
 * The write never touches the item's identity: an expression's `key`, a clip's `clip#N`, a VRMA's `name` are what
 * the view resolves, and a `callName` only adds a published alias. VRM's extra quirk is that a clip's `label`
 * doubles as the prompt's wire name — resolution maps label→`clip#N` before the view sees anything (see
 * `resolveMotionKey`), which is exactly what lets a label rename here stay a rename and not a break.
 *
 * The prompt follow-through has the live2d rule, verbatim: **an authored prompt is the user's text, not ours to
 * regenerate.** Each stored prompt is compared against what the *old* record was generating (with the old
 * VRMA list); only a still-matching copy is rebuilt. `publishVRMPrompt` bumps the version only when the pair
 * actually changed (P3-D13), so a human-only note edit is a quiet no-op rather than a version storm.
 */
import type { HostServices, ModelId } from '@proj-airi/stage-renderer-sdk'

import type { AnnotationKind } from '../annotations'
import type { StoredVRM, StoredVRMA } from '../storage'

import { findAnnotationConflict, NOTE_MAX, normalizeAnnotationText, normalizeTokenName } from '../annotations'
import { buildVRMPrompt, publishVRMPrompt, readStoredPrompt } from '../prompt'
import { listVrmaRecords, readModelRecord, writeModelRecord, writeVrmaRecord } from '../storage'

/** The four fields a Studio row edits. A patch carries one at a time; `undefined` leaves a field untouched. */
export interface StudioAnnotationFields {
  /** Human-facing name. `''` keeps it for expressions and clips (the types require a label) and clears it for a VRMA. */
  label?: string
  /** Human-facing note, Studio-only. `''` clears. */
  description?: string
  /** Published token name. `''`, or the name the item already publishes, clears the alias. */
  callName?: string
  /** What the model reads beside the token; the prompt falls back to `description` when absent. `''` clears. */
  promptNote?: string
}

export interface StudioAnnotationPatch extends StudioAnnotationFields {
  kind: AnnotationKind
  /** Expression `key`, animation `key` (`clip#N`), or VRMA `vrmaId` — the row's stable identity. */
  key: string
}

export type StudioAnnotationError = 'model-missing' | 'unknown-key' | 'call-name-conflict'

export type StudioAnnotationOutcome
  = | { ok: true, changed: boolean, record: StoredVRM, custom: StoredVRMA[] }
    | { ok: false, error: StudioAnnotationError, conflictKey?: string }

interface AppliedAnnotation {
  found: boolean
  changed: boolean
  conflictKey?: string
  record: StoredVRM
  custom: StoredVRMA[]
}

/** Normalize a text field; the empty result means "cleared" (`undefined`), not "store empty". */
function noteField(raw: string): string | undefined {
  const value = normalizeAnnotationText(raw, NOTE_MAX)
  return value === ''
    ? undefined
    : value
}

/** The name an item of this kind publishes with no alias — the alias that equals it is no alias at all. */
function ownPublishedName(kind: AnnotationKind, item: { key?: string, label?: string, name?: string, callName?: string }): string | undefined {
  if (kind === 'expression')
    return item.key
  if (kind === 'animation')
    return item.label
  return item.name
}

/** Apply one field-set to a catalogue item shape; shared by all three kinds. */
function applyFields<T extends Record<string, unknown>>(
  item: T,
  kind: AnnotationKind,
  patch: StudioAnnotationFields,
): { changed: boolean, next: T } {
  const fields: Array<[keyof StudioAnnotationFields, string | undefined]> = []
  if (patch.label !== undefined) {
    const value = normalizeAnnotationText(patch.label)
    // Expressions and clips are displayed by their label (the types require one), so an empty label edit is an
    // unfinished edit; a VRMA's label is optional, so clearing it returns the row to the `name (custom)` display.
    fields.push([
      'label',
      kind === 'vrma'
        ? (value === ''
            ? undefined
            : value)
        : (value === ''
            ? (item.label as string)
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
  if (patch.callName !== undefined) {
    const alias = normalizeTokenName(patch.callName)
    fields.push([
      'callName',
      alias === '' || alias === ownPublishedName(kind, item as never)
        ? undefined
        : alias,
    ])
  }

  const next: Record<string, unknown> = { ...item }
  let changed = false
  for (const [field, value] of fields) {
    if (item[field as string] === value)
      continue
    changed = true
    if (value === undefined)
      delete next[field as string]
    else
      next[field as string] = value
  }
  return { changed, next: next as T }
}

/**
 * The records with one item's fields edited; pure, so the awkward cases are assertable.
 *
 * A conflict must refuse the *whole* patch, not silently drop one field, so the alias is checked against the
 * kind's namespace (clips and VRMAs share the motion one) before anything is applied.
 */
export function applyStudioAnnotation(record: StoredVRM, custom: StoredVRMA[], patch: StudioAnnotationPatch): AppliedAnnotation {
  if (patch.kind === 'expression') {
    const index = record.expressions.findIndex(expression => expression.key === patch.key)
    if (index === -1) {
      return {
        found: false,
        changed: false,
        record,
        custom,
      }
    }
    const item = record.expressions[index] as unknown as Record<string, unknown>
    if (patch.callName !== undefined) {
      const alias = normalizeTokenName(patch.callName)
      if (alias !== '' && alias !== item.key) {
        const conflict = findAnnotationConflict('expression', patch.key, alias, record, custom)
        if (conflict !== undefined) {
          return {
            found: true,
            changed: false,
            conflictKey: conflict,
            record,
            custom,
          }
        }
      }
    }
    const { changed, next } = applyFields(item, 'expression', patch)
    if (!changed) {
      return {
        found: true,
        changed: false,
        record,
        custom,
      }
    }
    const expressions = [...record.expressions]
    expressions[index] = next as unknown as StoredVRM['expressions'][number]
    return {
      found: true,
      changed: true,
      record: { ...record, expressions },
      custom,
    }
  }

  if (patch.kind === 'animation') {
    const index = record.animations.findIndex(animation => animation.key === patch.key)
    if (index === -1) {
      return {
        found: false,
        changed: false,
        record,
        custom,
      }
    }
    const item = record.animations[index] as unknown as Record<string, unknown>
    if (patch.callName !== undefined) {
      const alias = normalizeTokenName(patch.callName)
      if (alias !== '' && alias !== item.label) {
        const conflict = findAnnotationConflict('animation', patch.key, alias, record, custom)
        if (conflict !== undefined) {
          return {
            found: true,
            changed: false,
            conflictKey: conflict,
            record,
            custom,
          }
        }
      }
    }
    const { changed, next } = applyFields(item, 'animation', patch)
    if (!changed) {
      return {
        found: true,
        changed: false,
        record,
        custom,
      }
    }
    const animations = [...record.animations]
    animations[index] = next as unknown as StoredVRM['animations'][number]
    return {
      found: true,
      changed: true,
      record: { ...record, animations },
      custom,
    }
  }

  const index = custom.findIndex(vrma => vrma.vrmaId === patch.key)
  if (index === -1) {
    return {
      found: false,
      changed: false,
      record,
      custom,
    }
  }
  const item = custom[index] as unknown as Record<string, unknown>
  if (patch.callName !== undefined) {
    const alias = normalizeTokenName(patch.callName)
    if (alias !== '' && alias !== item.name) {
      const conflict = findAnnotationConflict('vrma', patch.key, alias, record, custom)
      if (conflict !== undefined) {
        return {
          found: true,
          changed: false,
          conflictKey: conflict,
          record,
          custom,
        }
      }
    }
  }
  const { changed, next } = applyFields(item, 'vrma', patch)
  if (!changed) {
    return {
      found: true,
      changed: false,
      record,
      custom,
    }
  }
  const updated = [...custom]
  updated[index] = next as unknown as StoredVRMA
  return {
    found: true,
    changed: true,
    record,
    custom: updated,
  }
}

/**
 * Annotate one catalogue item and carry the change through the driver's own state.
 *
 * One durable write (the model record, or the VRMA record for a custom animation), then the prompt
 * reconciliation the header describes, per profile, with the VRMA list the generated text is built from.
 */
export async function commitStudioAnnotationEdit(
  services: HostServices,
  modelId: ModelId,
  patch: StudioAnnotationPatch,
): Promise<StudioAnnotationOutcome> {
  const record = await readModelRecord(services.storage, modelId)
  if (!record)
    return { ok: false, error: 'model-missing' }
  const custom = await listVrmaRecords(services.storage, modelId)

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

  if (patch.kind === 'vrma') {
    const edited = applied.custom.find(vrma => vrma.vrmaId === patch.key)
    if (edited)
      await writeVrmaRecord(services.storage, modelId, edited)
  }
  else {
    await writeModelRecord(services.storage, applied.record)
  }

  const generatedBefore = buildVRMPrompt(record, custom).text
  for (const profile of applied.record.profiles) {
    const stored = await readStoredPrompt(services.storage, modelId, profile.profileId)
    if (stored && stored.text !== generatedBefore)
      continue
    await publishVRMPrompt({
      services,
      record: applied.record,
      profileId: profile.profileId,
      custom: applied.custom,
      regenerate: true,
    })
  }

  return {
    ok: true,
    changed: true,
    record: applied.record,
    custom: applied.custom,
  }
}
