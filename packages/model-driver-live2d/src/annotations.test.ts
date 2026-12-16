/**
 * The token vocabulary rules (`annotations.ts`).
 *
 * The parts worth pinning are the ones a wrong answer makes silently ambiguous: which spelling wins when a name
 * matches both a key and an alias, what characters may reach a marker, and which alias claims count as conflicts.
 * All DOM-free.
 */
import type { StoredLive2DModel } from './storage'

import { describe, expect, it } from 'vitest'

import {
  findAnnotationConflict,
  modelNote,
  normalizeAnnotationText,
  normalizeTokenName,
  publishedExpressionName,
  publishedMotionName,
  resolveExpressionKey,
  resolveMotionKey,
} from './annotations'

const RECORD: StoredLive2DModel = {
  modelId: 'model_1',
  name: 'Hiyori',
  importedAt: 1,
  byteSize: 3,
  settingsFile: 'Hiyori.model3.json',
  profiles: [
    { profileId: 'profile_1', name: 'Default' },
  ],
  expressions: [
    { key: 'happy', label: 'Happy', callName: 'beaming' },
    { key: 'ParamHappy', label: 'ParamHappy' },
  ],
  motions: [
    {
      key: 'Idle#0',
      group: 'Idle',
      index: 0,
      callName: 'breath',
    },
    { key: 'Wave#1', group: 'Wave', index: 1 },
  ],
  hitAreas: [],
}

describe('token names', () => {
  it('strips every character that would end or escape a marker', () => {
    expect(normalizeTokenName('say "hi" |> now')).toBe('say hi now')
    expect(normalizeTokenName('a\\b<c>d|e')).toBe('a b c d e')
  })

  it('collapses runs, trims, and caps at the marker budget', () => {
    expect(normalizeTokenName('  lots \n of \t space  ')).toBe('lots of space')
    expect(normalizeTokenName('x'.repeat(120))).toHaveLength(40)
  })

  it('collapses display text without touching single spaces', () => {
    expect(normalizeAnnotationText(' A bashful\nsmile.  ')).toBe('A bashful smile.')
  })
})

describe('cue resolution', () => {
  it('prefers the raw key over any alias, so a key can never be shadowed', () => {
    // `ParamHappy` is one item's key and could be another's alias; the key answer must win.
    const shadowed: StoredLive2DModel = {
      ...RECORD,
      expressions: [
        { key: 'a', label: 'A', callName: 'ParamHappy' },
        { key: 'ParamHappy', label: 'PH' },
      ],
    }
    expect(resolveExpressionKey(shadowed, 'ParamHappy')).toBe('ParamHappy')
  })

  it('maps an alias back to its key, and passes an unknown name through for the renderer to refuse', () => {
    expect(resolveExpressionKey(RECORD, 'beaming')).toBe('happy')
    expect(resolveExpressionKey(RECORD, 'happy')).toBe('happy')
    expect(resolveExpressionKey(RECORD, 'nope')).toBe('nope')
    expect(resolveMotionKey(RECORD, 'breath')).toBe('Idle#0')
    expect(resolveMotionKey(RECORD, 'Wave#1')).toBe('Wave#1')
    expect(resolveMotionKey(RECORD, 'nope')).toBe('nope')
  })

  it('publishes the alias for either spelling of a name', () => {
    expect(publishedExpressionName(RECORD, 'happy')).toBe('beaming')
    expect(publishedExpressionName(RECORD, 'beaming')).toBe('beaming')
    expect(publishedExpressionName(RECORD, 'ParamHappy')).toBe('ParamHappy')
    expect(publishedMotionName(RECORD, 'Idle#0')).toBe('breath')
  })
})

describe('alias conflicts', () => {
  it('refuses a name another item claims as its own key or alias', () => {
    expect(findAnnotationConflict(RECORD, 'expression', 'happy', 'ParamHappy')).toBe('ParamHappy')
    expect(findAnnotationConflict(RECORD, 'expression', 'happy', 'beaming')).toBeUndefined() // its own alias
    expect(findAnnotationConflict(RECORD, 'motion', 'Idle#0', 'Wave#1')).toBe('Wave#1')
    expect(findAnnotationConflict(RECORD, 'motion', 'Idle#0', 'breath')).toBeUndefined()
    expect(findAnnotationConflict(RECORD, 'motion', 'Idle#0', 'free')).toBeUndefined()
  })
})

describe('prompt notes', () => {
  it('prefers the prompt-facing note and falls back to the human note', () => {
    expect(modelNote({})).toBeUndefined()
    expect(modelNote({ description: 'for you' })).toBe('for you')
    expect(modelNote({ description: 'for you', promptNote: 'for the model' })).toBe('for the model')
  })
})
